/**
 * Scheduled-ingestion DISPATCHER (S0-v2 D4 + #1016 per-env schedules).
 *
 * Decides which job a cron event is, acquires the pass's seams, and applies the
 * per-environment AC1 guard (production owns upstream ingest, staging owns
 * import, and both deployed environments drain pending work). What each job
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
import { Budget } from "../ingest/budgets";
import type { ObjectStore } from "../publish/object-store";
import { r2ObjectStore } from "../publish/object-store";
import { publishSnapshot, type PublishResult } from "../publish/snapshot";
import { gcSnapshots, type GcResult } from "../publish/snapshot-gc";
import { publishAfterRun, type DailyRunOutcome } from "../publish/daily-snapshot";
import { snapshotSourceFor, type SnapshotSource } from "../import/snapshot-source";
import { cronKind, guardCron, runImportJob, type CronKind } from "../import/schedule";
import type { ImportResult } from "../import/import-snapshot";
import { hourlyIngestBudget, runtimeEnvironment } from "../operational-config";
import { CRON_PASS_DEADLINE_MS } from "../cron-config";
import type { UpstreamAccess } from "../ingest/sources";
import type { Env } from "../index";
import {
  SNAPSHOT_KEEP,
  runDailyJob,
  runPendingDrainJob,
  runSeedJob,
  runTtlJob,
  type PendingDrainJobDependencies,
  type SeedJobDependencies,
  type TtlJobDependencies,
} from "./cron-jobs";
import {
  LAUNCH_RELEASE_MODE,
  productionLaunchDependencies,
  runLaunchSlotPass,
  type CatalogReleaseMode,
  type LaunchSlotDependencies,
} from "./launch-catalog";
import { readDistinctLedgerState } from "../ingest/daily-distinct";

interface ScheduledInput {
  readonly cron: string;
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
const NO_BATCH: CronJobResult = { attempted: 0, ingested: 0, skipped: 0, failed: 0 };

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
type HourlyJobDependencies = PendingDrainJobDependencies & TtlJobDependencies;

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
}

/** One work's ingest on a cron pass: the production `IngestBangumi`, under the pass's upstream access. */
export function ingestOnPass(query: CatalogPrisma, bangumiId: string, upstream: UpstreamAccess): Promise<IngestResult> {
  return catalogIngestBangumi(query, upstream.egressSigningKey).ingest(bangumiId, { signal: upstream.signal });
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
  importSource: (env) => snapshotSourceFor(env),
  runImport: (query, source) => runImportJob(query, source),
  distinctLedger: (query) => readDistinctLedgerState(query),
};

export function createScheduledHandler(
  dependencies: CronDependencies = DEFAULT_DEPENDENCIES,
): ScheduledHandler {
  return async (controller, env) => {
    const deadline = AbortSignal.timeout(CRON_PASS_DEADLINE_MS);
    const connStr = await connectionString(env);
    if (!connStr) throw new Error("catalog database not configured");
    const kind = cronKind(controller.cron);
    if (kind === "unknown") throw new Error("Unknown catalog cron: " + controller.cron);
    if (guardCron(kind, runtimeEnvironment(env.ENVIRONMENT)).denied) {
      logCronCompletion(kind, NO_BATCH);
      return;
    }
    const mode = dependencies.releaseMode ?? LAUNCH_RELEASE_MODE;
    const environment = runtimeEnvironment(env.ENVIRONMENT);
    if (launchDenies(kind, mode, environment)) {
      logCronCompletion(kind, NO_BATCH);
      return;
    }
    const store = dependencies.snapshotStore(env.SNAPSHOT_BUCKET);
    const source = dependencies.importSource(env);
    const upstream = { egressSigningKey: await egressSigningKeyFromEnv(env), signal: deadline };
    const context: CronContext = { store, importSource: source, upstream };
    const result = await runCron(kind, connStr, dependencies, context, mode);
    logCronCompletion(kind, result);
  };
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
type ScheduledCronKind = Exclude<CronKind, "unknown">;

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

/** What one cron pass resolved from the environment before it starts. */
interface CronContext {
  readonly store: ObjectStore | null;
  readonly importSource: SnapshotSource | null;
  /** The egress signing key and the pass's deadline signal, handed to every upstream call. */
  readonly upstream: UpstreamAccess;
}

/** Every cron run leaves an "it finished, here's what it did" signal. */
function logCronCompletion(kind: CronKind, result: CronJobResult): void {
  console.log(
    `${kind} cron: attempted=${String(result.attempted)} ingested=${String(result.ingested)}`
      + ` skipped=${String(result.skipped)} failed=${String(result.failed)}`,
  );
}

/**
 * Run one cron pass on the ONE runtime its kind needs, disposed on scope exit.
 *
 * `dailyDiscover` runs its ingest AND its snapshot publish on that seam, and
 * since #1633 `dailyImport` takes it too: the staging import was the last job
 * with a client of its own, and it had one only because it still wrote the
 * pre-Prisma column set.
 */
async function runCron(
  kind: ScheduledCronKind,
  connStr: string,
  dependencies: CronDependencies,
  context: CronContext,
  mode: CatalogReleaseMode,
): Promise<CronJobResult> {
  const seam = await dependencies.connectPrisma(connStr);
  try {
    return await runCronKind(kind, seam.query, dependencies, context, mode);
  } finally {
    await seam.dispose();
  }
}

/** The pass itself, once its seam is open: the two publishing kinds, then ingest. */
async function runCronKind(
  kind: ScheduledCronKind,
  query: CatalogPrisma,
  dependencies: CronDependencies,
  context: CronContext,
  mode: CatalogReleaseMode,
): Promise<CronJobResult> {
  if (kind === "dailyImport") {
    await runDailyImport(query, dependencies, context.importSource);
    return NO_BATCH;
  }
  if (kind === "dailyDiscover") {
    await publishDailyDiscover(query, dependencies, context.store, context.upstream);
    return NO_BATCH;
  }
  return runIngestKind(kind, query, dependencies, context.upstream, mode, context.store);
}

/**
 * The three kinds that only ever run ingest batches. In launch mode the
 * hourly `:17` pass is the launch batches' carrier instead: it neither drains
 * pending work nor refreshes stale rows, and outside the three UTC slots it
 * is a silent no-op.
 */
function runIngestKind(
  kind: Exclude<CronKind, "unknown" | "dailyDiscover" | "dailyImport">,
  query: CatalogPrisma,
  dependencies: CronDependencies,
  upstream: UpstreamAccess,
  mode: CatalogReleaseMode,
  store: ObjectStore | null,
): Promise<CronJobResult> {
  if (kind === "ttl" && mode === "launch-first-fill") {
    return runLaunchSlotPass(query, store, upstream, dependencies.launch ?? productionLaunchDependencies());
  }
  if (kind === "seed") return runSeedJob(query, dependencies, upstream);
  if (kind === "ttl") return runProductionHourlyJob(query, dependencies, upstream);
  return runPendingDrainJob(query, dependencies, undefined, upstream);
}

/** The daily run, then the snapshot publish, both on this pass's one seam. */
async function publishDailyDiscover(
  query: CatalogPrisma,
  dependencies: DailyDiscoverDependencies,
  store: ObjectStore | null,
  upstream: UpstreamAccess,
): Promise<void> {
  await publishAfterRun(store, {
    runDailyIngest: () => dependencies.runDailyIngest(query, upstream),
    publishRun: (snapshotStore, sourceRunId, createdAt) => dependencies.publishRun(query, snapshotStore, sourceRunId, createdAt),
    gcSnapshots: (snapshotStore) => dependencies.gcSnapshots(snapshotStore),
  });
}

/** Production reuses the existing hourly event: durable intent first, TTL second. */
async function runProductionHourlyJob(
  query: CatalogPrisma,
  dependencies: HourlyJobDependencies,
  upstream: UpstreamAccess,
): Promise<CronJobResult> {
  const budget = new Budget(hourlyIngestBudget());
  const pending = await runPendingDrainJob(query, dependencies, budget, upstream);
  const stale = await runTtlJob(query, dependencies, budget, upstream);
  return combineResults(pending, stale);
}

function combineResults(left: CronJobResult, right: CronJobResult): CronJobResult {
  return {
    attempted: left.attempted + right.attempted,
    ingested: left.ingested + right.ingested,
    skipped: left.skipped + right.skipped,
    failed: left.failed + right.failed,
  };
}

/** The daily staging import's own result never carried a batch count
 * (`CronJobResult` above stays zeroed for it); log its outcome directly so a
 * validation/activation failure is not a silent no-op. */
async function runDailyImport(
  query: CatalogPrisma,
  dependencies: DailyImportDependencies,
  importSource: SnapshotSource | null,
): Promise<void> {
  logImportOutcome(await dependencies.runImport(query, importSource));
}

/** The import's own failure reason is the signal; success logs the snapshot id. */
function logImportOutcome(result: ImportResult): void {
  if (result.status === "invalid") {
    console.error("[dailyImport] " + result.reason);
    return;
  }
  console.log("[dailyImport] imported snapshot " + result.snapshotId);
}
