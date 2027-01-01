/**
 * Scheduled-ingestion DISPATCHER (S0-v2 D4 + #1016 per-env schedules).
 *
 * Decides which job a cron event is, acquires the pass's seams, and applies the
 * per-environment AC1 guard (production owns upstream ingest, staging owns
 * import, and production drains pending work). What each job
 * then DOES lives in `./cron-jobs`; kept out of the Worker entry so the
 * composition root stays a slim list of mounts and entrypoint exports.
 *
 * Each pass arms its deadline (`CRON_PASS_DEADLINE_MS`) the moment it starts and
 * hands that signal, with the egress signing key, to every job: it aborts the
 * upstream requests in flight and stops a batch before Cloudflare's 15-minute
 * limit would cut the pass off mid-write.
 */
import { connectionString } from "../db/connections";
import type { CatalogPrisma } from "../db/prisma";
import { prismaAccess } from "../db/prisma-first-use";
import { catalogIngestBangumi } from "../ingest/ingest-bangumi";
import type { IngestResult } from "../ingest/ingest-bangumi";
import { egressSigningKeyFromEnv } from "../ingest/anitabi-egress";
import { listDoneBangumiIds, listDrainableBangumiIds, listStaleBangumiIds } from "../ingest/cron-queries";
import type { ObjectStore } from "../publish/object-store";
import { r2ObjectStore } from "../publish/object-store";
import { publishSnapshot, type PublishResult } from "../publish/snapshot";
import { gcSnapshots, type GcResult } from "../publish/snapshot-gc";
import type { DailyRunOutcome } from "../publish/daily-snapshot";
import { snapshotSourceFor, type SnapshotSource } from "../import/snapshot-source";
import { cronKind, guardCron, runImportJob, type CronKind } from "../import/schedule";
import type { ImportResult } from "../import/import-snapshot";
import { runtimeEnvironment, utcDateOf } from "../operational-config";
import { CRON_PASS_DEADLINE_MS } from "../cron-config";
import type { UpstreamAccess } from "../ingest/sources";
import type { Env } from "../index";
import {
  SNAPSHOT_KEEP,
  runDailyJob,
  type PendingDrainJobDependencies,
  type SeedJobDependencies,
  type TtlJobDependencies,
} from "./cron-jobs";
import { emitLaunchSlot, emitMissedLaunch } from "../settlement/launch-slot-event";
import { resolveLaunchSlot } from "../ingest/launch-works";
import {
  LAUNCH_RELEASE_MODE,
  type CatalogReleaseMode,
  type LaunchClock,
  type LaunchSlotDependencies,
} from "./launch-catalog";
import { readDistinctLedgerState } from "../ingest/ttl-admission";
import { runCron, logCronCompletion, settlementTelemetry, type CronContext } from "./cron-pass";
export { NO_BATCH } from "./cron-pass";
import { NO_BATCH } from "./cron-pass";

interface ScheduledInput {
  readonly cron: string;
  /** The event's own schedule time in ms epoch; the launch slot is resolved from it, never the wall clock. */
  readonly scheduledTime?: number;
}

export type ScheduledEnvironment = Partial<Env>;
export type ScheduledHandler = (
  controller: ScheduledInput,
  env: ScheduledEnvironment,
) => Promise<void>;

/**
 * Outcome of one cron pass. Every attempted work lands in exactly one count, so
 * `ingested + skipped + failed = attempted`: `skipped` is a work with nothing
 * for this pass to ingest (another invocation holds it or took its claim over,
 * its last failure is still parked, or upstream has no points for it), and
 * `failed` is an ingest that failed or threw.
 */
export interface CronJobResult {
  readonly attempted: number;
  readonly ingested: number;
  readonly skipped: number;
  readonly failed: number;
}

/** The summary of a pass that ran no ingest batch: denied, or a daily publish or import. */


/** The daily discover pass's dependencies: the run, then the snapshot publish and the pool's GC. */
export interface DailyDiscoverDependencies {
  runDailyIngest: (query: CatalogPrisma, upstream: UpstreamAccess) => Promise<DailyRunOutcome>;
  publishRun: (query: CatalogPrisma, store: ObjectStore, sourceRunId: string, createdAt: string) => Promise<PublishResult>;
  gcSnapshots: (store: ObjectStore) => Promise<GcResult>;
}

/** The daily staging import's dependency. */
export interface DailyImportDependencies {
  /** Run the daily staging import over the pass's seam (AC1/AC3/AC4). */
  runImport: (query: CatalogPrisma, source: SnapshotSource | null) => Promise<ImportResult>;
}

/** The production hourly pass drains pending work, then refreshes stale work. */
export type HourlyJobDependencies = PendingDrainJobDependencies & TtlJobDependencies;

/**
 * Injectable seams for the scheduled handler; tests substitute every one.
 *
 * The handler opens a pass with its own three — the pass's Prisma seam, the
 * snapshot store and the import source — and hands each job only the
 * dependencies that job's interface names. Every job takes the pass's
 * {@link CatalogPrisma} (#1630, #1633) — the staging import was the last one on
 * a seam of its own, and joined this one when the Drizzle client left the
 * repository.
 */
export interface CronDependencies
  extends SeedJobDependencies, TtlJobDependencies, PendingDrainJobDependencies,
  DailyDiscoverDependencies, DailyImportDependencies {
  /** Acquire this cron pass's Prisma seam; the handler disposes it when done. */
  connectPrisma: (connectionString: string) => Promise<CronPrisma>;
  snapshotStore: (bucket: R2Bucket | undefined) => ObjectStore | null;
  /** Build the read-only snapshot source, or null when no import binding exists (AC2). */
  importSource: (env: ScheduledEnvironment) => SnapshotSource | null;
  /** The release mode this deployment runs in; absent = the checked-in switch. */
  releaseMode?: CatalogReleaseMode;
  /** The launch slot pass's seams; absent = the production launch dependencies. */
  launch?: LaunchSlotDependencies;
  /**
   * The execution clock the pass's slot resolution and day keys read. Tests
   * pin it so the delivery-lateness check is exercised deterministically;
   * absent = the wall clock.
   */
  nowMs?: () => number;
  /**
   * The settlement telemetry sink the pass's `catalog_settlement` emissions
   * write through; absent = the console transport. Explicitly null means no
   * settlement emission at all (tests that pin console output verbatim).
   */
  settlementSink?: ((line: string) => void) | null;
}

/** One work's ingest on a cron pass: the production `IngestBangumi`, under the pass's upstream access. */
export function ingestOnPass(query: CatalogPrisma, bangumiId: string, upstream: UpstreamAccess): Promise<IngestResult> {
  return catalogIngestBangumi(query, upstream.egressSigningKey).ingest(
    bangumiId,
    { signal: upstream.signal, reserveWork: upstream.reserveWork },
  );
}

const DEFAULT_DEPENDENCIES: CronDependencies = {
  connectPrisma: defaultCronPrisma,
  ingestBangumi: ingestOnPass,
  listDoneBangumiIds,
  listDrainableBangumiIds,
  listStaleBangumiIds,
  runDailyIngest: (query, upstream) => runDailyJob(query, upstream),
  snapshotStore: (bucket) => (bucket ? r2ObjectStore(bucket) : null),
  publishRun: (query, store, sourceRunId, createdAt) => publishSnapshot({ query, store }, { sourceRunId, createdAt }),
  gcSnapshots: (store) => gcSnapshots(store, SNAPSHOT_KEEP),
  importSource: snapshotSourceFor,
  runImport: (query, source) => runImportJob(query, source),
  distinctLedger: (query, dayKey) => readDistinctLedgerState(query, dayKey),
};

/** Staging must ignore a retired drain or an unbound import even without a database secret. */
function inactiveStagingJob(kind: ScheduledCronKind, environment: ReturnType<typeof runtimeEnvironment>, source: SnapshotSource | null): boolean {
  return environment === "staging" && (kind === "pendingDrain" || (kind === "dailyImport" && source === null));
}

export function createScheduledHandler(
  dependencies: CronDependencies = DEFAULT_DEPENDENCIES,
): ScheduledHandler {
  return async (controller, env) => {
    const kind = cronKind(controller.cron);
    if (kind === "unknown") throw new Error("Unknown catalog cron: " + controller.cron);
    const mode = dependencies.releaseMode ?? LAUNCH_RELEASE_MODE;
    const environment = runtimeEnvironment(env.ENVIRONMENT);
    const source = dependencies.importSource(env);
    if (inactiveStagingJob(kind, environment, source)) {
      logCronCompletion(kind, NO_BATCH);
      return;
    }
    const deadline = AbortSignal.timeout(CRON_PASS_DEADLINE_MS);
    const passClock = dependencies.nowMs ?? (() => Date.now());
    const execMs = passClock();
    const clock: LaunchClock = { eventMs: controller.scheduledTime ?? execMs, execMs, nowMs: passClock };
    const failed = (error: unknown): never => {
      const batch = kind === "ttl" && mode === "launch-first-fill" ? resolveLaunchSlot(clock.eventMs, execMs) : null;
      if (batch && environment === "production") {
        const slot = { batch, utcDay: utcDateOf(clock.eventMs), source: "cron" as const, attempt: 1 };
        emitLaunchSlot(settlementTelemetry({ environment }, dependencies), slot,
          { ...NO_BATCH, reason: "unexpected_error" }, passClock() - execMs);
      }
      throw error;
    };
    const connStr = await connectionString(env).catch(failed);
    if (!connStr) return failed(new Error("catalog database not configured"));
    if (guardCron(kind, environment).denied || launchDenies(kind, mode, environment)) {
      logCronCompletion(kind, NO_BATCH);
      return;
    }
    if (isNonSlotLaunchFiring(kind, mode, clock)) {
      emitMissedLaunch(settlementTelemetry({ environment }, dependencies), clock);
      // Twenty-one of the day's twenty-four hourly firings land here: a
      // non-slot hour in launch mode has no work at all, so it must cost no
      // signing key read and no Prisma connection.
      logCronCompletion(kind, NO_BATCH);
      return;
    }
    const { seam, store, upstream } = await openPass(dependencies, env, deadline, connStr).catch(failed);
    const context: CronContext = { store, importSource: source, upstream, environment, clock };
    const result = await runCron(kind, seam, dependencies, context, mode);
    logCronCompletion(kind, result);
  };
}

async function openPass(dependencies: CronDependencies, env: ScheduledEnvironment, signal: AbortSignal, connStr: string) {
  const store = dependencies.snapshotStore(env.SNAPSHOT_BUCKET);
  const upstream = { egressSigningKey: await egressSigningKeyFromEnv(env), signal };
  return { seam: await dependencies.connectPrisma(connStr), store, upstream };
}

/**
 * Whether this firing is a non-launch delivery of launch mode's `:17` carrier
 * — no work, no signing key read, no Prisma connection. The check is THE
 * unified slot resolution (`../ingest/launch-works` `resolveLaunchSlot`), the
 * same one the slot pass itself runs: an event that is not an exact slot, a
 * next-day redelivery, or a delivery past the lateness bound all end here.
 */
function isNonSlotLaunchFiring(kind: ScheduledCronKind, mode: CatalogReleaseMode, clock: LaunchClock): boolean {
  if (kind !== "ttl" || mode !== "launch-first-fill") return false;
  return resolveLaunchSlot(clock.eventMs, clock.execMs) === null;
}

/**
 * The launch-mode ingest guard (production only): the seed, daily discovery
 * and pending-drain passes do not run while production is filling its first
 * catalog. The hourly `:17` pass is NOT denied — it is the launch batches'
 * carrier, and `runIngestKind` routes it to the slot pass instead. Staging
 * keeps every schedule it ever had.
 */
function launchDenies(kind: ScheduledCronKind, mode: CatalogReleaseMode, environment: ReturnType<typeof runtimeEnvironment>): boolean {
  if (mode !== "launch-first-fill" || environment !== "production") return false;
  return kind === "seed" || kind === "dailyDiscover" || kind === "pendingDrain";
}

/** The cron kinds that survive `cronKind`'s "unknown" arm. */
export type ScheduledCronKind = Exclude<CronKind, "unknown">;

/** This cron pass's Prisma seam, plus the disposal that gives its connection back. */
export interface CronPrisma {
  readonly query: CatalogPrisma;
  dispose(): Promise<void>;
}

/** The production seam: one runtime, disposed when the pass ends. */
async function defaultCronPrisma(connStr: string): Promise<CronPrisma> {
  const { acquireCatalogRuntime, catalogPrisma } = await prismaAccess();
  const runtime = await acquireCatalogRuntime(connStr);
  return {
    query: catalogPrisma(runtime),
    dispose: async () => { await runtime[Symbol.asyncDispose](); },
  };
}
