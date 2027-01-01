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
import { consoleTelemetrySink } from "../media/telemetry";
import { emitFirstFillSettlement, emitRunSettlement, type SettlementTelemetry } from "../settlement/emit";
import { emitImportSettlement } from "../settlement/import-settlement";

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
  seam: CronPrisma,
  dependencies: CronDependencies,
  context: CronContext,
  mode: CatalogReleaseMode,
): Promise<CronJobResult> {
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
    await runDailyImport(query, dependencies, context.importSource, context);
    return NO_BATCH;
  }
  if (kind === "dailyDiscover") {
    const upstream = dependencies.distinctLedger === undefined
      ? context.upstream
      : { ...context.upstream, reserveWork: distinctReservation(query, { nowMs: context.clock.nowMs, reserveFloor: 0 }) };
    await publishDailyDiscover(query, dependencies, context.store, upstream, context);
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
    const upstream = distinctUpstream(query, dependencies, context, kind, mode);
    const telemetry = settlementTelemetry(context, dependencies);
    const launch = { ...(dependencies.launch ?? productionLaunchDependencies()), telemetry };
    const result = await runLaunchSlotPass(query, context.store, upstream, launch, context.clock);
    if (result.scan !== undefined && telemetry !== null) {
      await emitFirstFillSettlement(query, telemetry, context.store, result.scan,
        result.attempted, elapsedMs(context));
    }
    return result;
  }
  // The admission pre-filter still reads the pass's opening day (a snapshot
  // optimization — the reservation is the authority), while the reservations
  // themselves resolve day and floor per call through the pass's clock.
  const dayKey = utcDateOf(context.clock.execMs);
  const upstream = distinctUpstream(query, dependencies, context, kind, mode);
  if (kind === "seed") return runSeedJob(query, dependencies, upstream);
  if (kind === "ttl") return runProductionHourlyJob(query, dependencies, upstream, dayKey);
  return runPendingDrainJob(query, dependencies, undefined, upstream);
}


/**
 * The pass's upstream access with its atomic distinct-work reservation bound,
 * when the ledger seam exists. The UTC day AND the floor resolve per
 * reservation through the pass's own clock: a pass straddling midnight
 * charges the day its upstream calls actually land in — matching the egress
 * service's Redis-`TIME` ledger — and obeys that day's own reserve, so the
 * fresh day is never silently spent against a stale opening-day string.
 */
function distinctUpstream(
  query: CatalogPrisma,
  dependencies: CronDependencies,
  context: CronContext,
  kind: ScheduledCronKind,
  mode: CatalogReleaseMode,
): UpstreamAccess {
  if (dependencies.distinctLedger === undefined) return context.upstream;
  const reserveWork: ReserveDistinctWork = distinctReservation(query, {
    nowMs: context.clock.nowMs,
    reserveFloor: (dayKey) => reserveFloorForDay(query, dependencies, context, kind, mode, dayKey),
  });
  return { ...context.upstream, reserveWork };
}

/**
 * The reserve floor for the UTC day ONE reservation is charging: the slots
 * that day's resumable daily run is still owed, read per day (and cached per
 * day by the reservation closure). Only production normal mode has a daily
 * run to protect, and only the TTL/drain passes reserve against it — the
 * seed pass is a bounded one-shot list and the daily pipeline IS the run, so
 * both coordinate at floor 0: counted, never starved out.
 */
async function reserveFloorForDay(
  query: CatalogPrisma,
  dependencies: CronDependencies,
  context: CronContext,
  kind: ScheduledCronKind,
  mode: CatalogReleaseMode,
  dayKey: string,
): Promise<number> {
  // Launch mode has no daily run at all — the batches are the day's only
  // publication — so reserving against an absent row (which reads as the full
  // work cap) would starve the fill itself out of the ledger.
  if (mode === "launch-first-fill" || kind === "seed" || kind === "dailyDiscover") return 0;
  if (context.environment !== "production" || dependencies.distinctLedger === undefined) return 0;
  const state = await dependencies.distinctLedger(query, dayKey);
  return state.reserveNeeded;
}

/**
 * The pass's settlement telemetry seam. Three states, never conflated: an
 * injected sink is used as-is, an UNDEFINED one is the deployed default
 * (`console.log` — the OTLP transport), and an explicit NULL is the caller's
 * deliberate opt-out, honored everywhere with no fallback at all.
 */
export function settlementTelemetry(context: Pick<CronContext, "environment">, dependencies: CronDependencies): SettlementTelemetry | null {
  if (dependencies.settlementSink === null) return null;
  return { environment: context.environment, sink: dependencies.settlementSink ?? consoleTelemetrySink() };
}

/** The pass's elapsed time in whole non-negative milliseconds, measured on its own clock seam. */
function elapsedMs(context: CronContext): number {
  const nowMs = context.clock.nowMs ?? (() => Date.now());
  return Math.max(0, Math.floor(nowMs() - context.clock.execMs));
}

/** The daily run, then the snapshot publish, both on this pass's one seam. */
async function publishDailyDiscover(
  query: CatalogPrisma,
  dependencies: DailyDiscoverDependencies,
  store: ObjectStore | null,
  upstream: UpstreamAccess,
  context?: CronContext,
): Promise<void> {
  const outcome = await publishAfterRun(store, {
    runDailyIngest: () => dependencies.runDailyIngest(query, upstream),
    publishRun: (snapshotStore, sourceRunId, createdAt) => dependencies.publishRun(query, snapshotStore, sourceRunId, createdAt),
    gcSnapshots: (snapshotStore) => dependencies.gcSnapshots(snapshotStore),
  });
  if (context !== undefined) {
    const telemetry = settlementTelemetry(context, dependencies as CronDependencies);
    if (telemetry !== null) {
      await emitRunSettlement(query, telemetry, store, "daily", outcome, elapsedMs(context));
    }
  }
}

/**
 * Production reuses the existing hourly event: durable intent first, TTL
 * second. The admission pre-filter reads the ONE day key the pass opened
 * with — a snapshot optimization, since within a day the reserve only ever
 * shrinks — while the reservations themselves resolve their UTC day per call
 * through the pass's clock (`../ingest/daily-distinct`), so a straddling pass
 * charges the day each upstream call actually lands in.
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
  context?: CronContext,
): Promise<void> {
  const result = await dependencies.runImport(query, importSource);
  logImportOutcome(result);
  if (context !== undefined && importSource !== null) {
    const telemetry = settlementTelemetry(context, dependencies as CronDependencies);
    if (telemetry !== null) {
      await emitImportSettlement(query, telemetry, importSource, result, elapsedMs(context));
    }
  }
}

/** The import's own failure reason is the signal; success logs the snapshot id. */
function logImportOutcome(result: ImportResult): void {
  if (result.status === "invalid") {
    console.error("[dailyImport] " + result.reason);
    return;
  }
  console.log("[dailyImport] imported snapshot " + result.snapshotId);
}
