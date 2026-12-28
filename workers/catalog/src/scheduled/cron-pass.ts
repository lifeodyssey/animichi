/**
 * The cron pass internals (split out of `./ingest-schedule`, which owns the
 * composition root and the routing guards): once the handler has resolved the
 * environment, the store and the signing key, everything from here on is the
 * pass itself — one Prisma seam, the distinct-work reservation wiring, and
 * the per-kind dispatch.
 */
import type { ImportResult } from "../import/import-snapshot";
import type { SnapshotSource } from "../import/snapshot-source";
import { hourlyIngestBudget, runtimeEnvironment, utcDateOf } from "../operational-config";
import { publishAfterRun } from "../publish/daily-snapshot";
import type { ObjectStore } from "../publish/object-store";
import { Budget } from "../ingest/budgets";
import type { UpstreamAccess } from "../ingest/sources";
import { distinctReservation, type ReserveDistinctWork } from "../ingest/daily-distinct";
import type { CatalogPrisma } from "../db/prisma";
import {
  runPendingDrainJob,
  runSeedJob,
  runTtlJob,
} from "./cron-jobs";
import {
  productionLaunchDependencies,
  runLaunchSlotPass,
  type CatalogReleaseMode,
  type LaunchClock,
} from "./launch-catalog";
import type { CronKind } from "../import/schedule";
import type { CronJobResult, CronPrisma, DailyDiscoverDependencies, DailyImportDependencies, HourlyJobDependencies, ScheduledCronKind } from "./ingest-schedule";

/** The batch accounting of a pass that did no ingest work at all. */
export const NO_BATCH: CronJobResult = { attempted: 0, ingested: 0, skipped: 0, failed: 0 };
import type { CronDependencies } from "./ingest-schedule";

/** What one cron pass resolved from the environment before it starts. */
export interface CronContext {
  readonly store: ObjectStore | null;
  readonly importSource: SnapshotSource | null;
  /** The egress signing key and the pass's deadline signal, handed to every upstream call. */
  readonly upstream: UpstreamAccess;
  readonly environment: ReturnType<typeof runtimeEnvironment>;
  /** The event time and the execution time the pass resolves slots and day keys from. */
  readonly clock: LaunchClock;
}

/** Every cron run leaves an "it finished, here's what it did" signal. */
export function logCronCompletion(kind: CronKind, result: CronJobResult): void {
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
export async function runCron(
  kind: ScheduledCronKind,
  connStr: string,
  dependencies: CronDependencies,
  context: CronContext,
  mode: CatalogReleaseMode,
): Promise<CronJobResult> {
  const seam: CronPrisma = await dependencies.connectPrisma(connStr);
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
    const upstream = dependencies.distinctLedger === undefined
      ? context.upstream
      : { ...context.upstream, reserveWork: distinctReservation(query, utcDateOf(context.clock.execMs), 0) };
    await publishDailyDiscover(query, dependencies, context.store, upstream);
    return NO_BATCH;
  }
  return runIngestKind(kind, query, dependencies, context, mode);
}

/**
 * The three kinds that only ever run ingest batches. In launch mode the
 * hourly `:17` pass is the launch batches' carrier instead: it neither drains
 * pending work nor refreshes stale rows, and outside the three UTC slots it
 * never gets here — the handler short-circuits those firings before any
 * connection is opened.
 */
async function runIngestKind(
  kind: Exclude<CronKind, "unknown" | "dailyDiscover" | "dailyImport">,
  query: CatalogPrisma,
  dependencies: CronDependencies,
  context: CronContext,
  mode: CatalogReleaseMode,
): Promise<CronJobResult> {
  if (kind === "ttl" && mode === "launch-first-fill") {
    const upstream = distinctUpstream(query, dependencies, context, 0);
    return runLaunchSlotPass(query, context.store, upstream, dependencies.launch ?? productionLaunchDependencies(), context.clock);
  }
  // The hourly and drain passes reserve against the day's publication: their
  // new distinct ids are admitted only inside what the resumable daily run
  // leaves. The seed pass is a bounded one-shot list, so like the daily run
  // itself it reserves at floor 0 — counted, never starved out.
  const dayKey = utcDateOf(context.clock.execMs);
  const floor = kind === "seed" ? 0 : await reserveFloor(query, dependencies, context);
  const upstream = distinctUpstream(query, dependencies, context, floor);
  if (kind === "seed") return runSeedJob(query, dependencies, upstream);
  if (kind === "ttl") return runProductionHourlyJob(query, dependencies, upstream, dayKey);
  return runPendingDrainJob(query, dependencies, undefined, upstream);
}

/**
 * The distinct-work reserve floor for a TTL or drain pass: the slots the
 * day's resumable daily run is still owed. Only production has a daily run
 * to protect, so other environments coordinate at floor 0 — their ledger
 * still counts every spend, the ceiling just does not partition.
 */
async function reserveFloor(
  query: CatalogPrisma,
  dependencies: CronDependencies,
  context: CronContext,
): Promise<number> {
  if (context.environment !== "production" || dependencies.distinctLedger === undefined) return 0;
  const state = await dependencies.distinctLedger(query, utcDateOf(context.clock.execMs));
  return state.reserveNeeded;
}

/** The pass's upstream access with its atomic distinct-work reservation bound, when the ledger seam exists. */
function distinctUpstream(
  query: CatalogPrisma,
  dependencies: CronDependencies,
  context: CronContext,
  reserveFloorValue: number,
): UpstreamAccess {
  if (dependencies.distinctLedger === undefined) return context.upstream;
  const reserveWork: ReserveDistinctWork = distinctReservation(query, utcDateOf(context.clock.execMs), reserveFloorValue);
  return { ...context.upstream, reserveWork };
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

/**
 * Production reuses the existing hourly event: durable intent first, TTL
 * second. Both jobs coordinate against the ONE day key the pass opened with:
 * a pass straddling UTC midnight must read its admission state and reserve
 * its works on the same ledger row, never split across two days.
 */
async function runProductionHourlyJob(
  query: CatalogPrisma,
  dependencies: HourlyJobDependencies,
  upstream: UpstreamAccess,
  dayKey: string,
): Promise<CronJobResult> {
  const budget = new Budget(hourlyIngestBudget());
  const pending = await runPendingDrainJob(query, dependencies, budget, upstream);
  const stale = await runTtlJob(query, dependencies, budget, upstream, dayKey);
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
