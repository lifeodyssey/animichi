/**
 * The launch first-fill release mode and its resumable batch executor
 * (owner decision 2026-12-28, `docs/ops/anitabi-egress.md` §"Production's
 * first catalog seed").
 *
 * THE RELEASE MODE SWITCH IS THIS FILE. `LAUNCH_RELEASE_MODE` is the single
 * source of truth every production ingest door reads — the cron dispatcher
 * (`./ingest-schedule`), the admin commands (`../import/admin-routes`) and the
 * service-binding entrypoint (`../index`). It is checked in as `"normal"`, so
 * landing this module changes nothing in any environment; flipping production
 * into the fill is a deliberate one-line edit in its own release. Tests never
 * edit the constant: every consumer resolves the mode through an injectable
 * seam that defaults to it.
 *
 * In `"launch-first-fill"` mode, production's hourly `:17` cron does not drain
 * pending work or refresh stale rows. At the three launch slots it runs at
 * most ONE batch — A at 08:17, B at 10:17, C at 12:17 UTC (`../ingest/launch-works`)
 * — and every other `:17` firing is a no-op. The batch reuses the daily run's
 * durable machinery (`runDailyIngestWith` over `catalogPorts`): the run id is
 * stable for its date and slot, so a duplicate cron delivery converges on one
 * row, and the singleflight claim is the deduplication. A row that exists at
 * all for today's slot means the slot already fired — partial and failed runs
 * do not re-hammer the same UTC day. The next UTC day's matching slot mints a
 * fresh run id, verifies which of the batch's works are still missing
 * (committed catalog rows + provenance, not the old run's ledger) and fills
 * only those.
 *
 * Publication is the final state of the same pass: only when every one of the
 * 21 manifest works verifies does the pass publish, keyed to the FINAL batch
 * (C) run's own id and start time so a retry replays rather than re-publishes.
 * The validation the publish passes refuses any candidate in which a launch
 * work carries no publishable point, any of the six object kinds is missing,
 * or a point/provenance row references a work the export does not carry.
 * Once all 21 works verify, later slots attempt nothing upstream: they only
 * verify and retry the publication, which costs the egress nothing.
 */
import type { CatalogPrisma } from "../db/prisma";
import { catalogPorts } from "../ingest/catalog-daily-run";
import { runDailyIngestWith, type RunPolicy, type RunPorts } from "../ingest/daily-run";
import type { UpstreamAccess } from "../ingest/sources";
import type { TieredWork } from "../ingest/tiers";
import {
  LAUNCH_BATCH_DEADLINE_MS,
  LAUNCH_WORK_IDS,
  launchRunId,
  launchSlotAt,
  priorBatchesOf,
  utcDateOf,
  type LaunchBatch,
} from "../ingest/launch-works";
import { readRunRow } from "../ingest/run-store";
import type { SqlOrmPlan } from "@prisma/orm-postgres/relational-core/types";
import type { ExportKind } from "../publish/candidate-export";
import { isPublishableSpotCoordinates } from "../publish/spot-coordinates";
import type { ObjectStore } from "../publish/object-store";
import { publishSnapshot, validateExport, type PublishResult, type ValidationVerdict } from "../publish/snapshot";
import { gcSnapshots } from "../publish/snapshot-gc";
import { SNAPSHOT_KEEP } from "./cron-jobs";
import type { RuntimeEnvironment } from "../operational-config";

/** The release modes the catalog's production ingest surface can be in. */
export type CatalogReleaseMode = "normal" | "launch-first-fill";

/**
 * THE release mode switch — the one line the red-light enablement edit flips.
 * Checked in as `"normal"`: launch first-fill is dark until the dedicated
 * enablement change, and everything downstream reads this constant as their
 * default.
 */
export const LAUNCH_RELEASE_MODE: CatalogReleaseMode = "normal";

/** Whether launch mode blocks production's manual ingest writes (admin commands and the service-binding entrypoint). */
export function launchBlocksManualIngest(environment: RuntimeEnvironment, mode: CatalogReleaseMode = LAUNCH_RELEASE_MODE): boolean {
  return mode === "launch-first-fill" && environment === "production";
}

/** What one launch slot pass did — the dispatcher's batch accounting shape. */
export interface LaunchSlotResult {
  readonly attempted: number;
  readonly ingested: number;
  readonly skipped: number;
  readonly failed: number;
}

/** The launch batch run's policy: only its own works, one pass of the batch, bounded like a cron pass. */
const LAUNCH_RUN_POLICY: RunPolicy = {
  staleRunningMs: 6 * 60 * 60 * 1000,
  tierIntervals: { high: 24 * 60 * 60 * 1000, medium: 7 * 24 * 60 * 60 * 1000, low: 30 * 24 * 60 * 60 * 1000 },
  newWorkCap: 0,
  keepHistory: 2,
  budget: { workLimit: 7, requestLimit: 14 },
};

/** The injectable seams one launch slot pass uses; production binds the durable defaults below. */
export interface LaunchSlotDependencies {
  /** Verify which launch works already carry committed points + provenance. */
  readonly verifyWorks: (query: CatalogPrisma, bangumiIds: readonly string[]) => Promise<ReadonlySet<string>>;
  /** Read a launch slot's durable run row status, or null when the slot never fired. */
  readonly readSlotStatus: (query: CatalogPrisma, runId: string) => Promise<string | null>;
  /** The final batch's most recent run identity (id + persisted start), or null while C never ran. */
  readonly readFinalRun: (query: CatalogPrisma) => Promise<{ runId: string; startedAt: string } | null>;
  /** Ingest one batch's missing works through the durable run machinery. */
  readonly runBatch: (query: CatalogPrisma, runId: string, missing: readonly string[], upstream: UpstreamAccess) => Promise<LaunchSlotResult>;
  /** Publish the launch snapshot through the launch validator. */
  readonly publish: (query: CatalogPrisma, store: ObjectStore, sourceRunId: string, createdAt: string) => Promise<PublishResult>;
  /** Reclaim recycled snapshot objects after a successful publish. */
  readonly gc: (store: ObjectStore) => Promise<unknown>;
  /** The clock the slot arithmetic and run keys are read from. */
  readonly nowMs: () => number;
}

/** The production seams: the durable queries and runners this module implements. */
export function productionLaunchDependencies(): LaunchSlotDependencies {
  return {
    verifyWorks: verifyLaunchWorks,
    readSlotStatus: readLaunchSlotStatus,
    readFinalRun: readLatestLaunchRun,
    runBatch: runLaunchBatch,
    publish: publishLaunchSnapshot,
    gc: (store) => gcSnapshots(store, SNAPSHOT_KEEP),
    nowMs: () => Date.now(),
  };
}

/**
 * One `:17` pass in launch mode. Silent no-op outside the three slots. Inside
 * a slot: verify first — a complete fill never re-ingests — then run today's
 * batch once for the works still missing, then publish when the fill is whole.
 */
export async function runLaunchSlotPass(
  query: CatalogPrisma,
  store: ObjectStore | null,
  upstream: UpstreamAccess,
  deps: LaunchSlotDependencies,
): Promise<LaunchSlotResult> {
  const epochMs = deps.nowMs();
  const batch = launchSlotAt(epochMs);
  if (batch === null) return noWork();
  const verified = await deps.verifyWorks(query, LAUNCH_WORK_IDS);
  let result = noWork();
  if (verified.size < LAUNCH_WORK_IDS.length && priorsComplete(batch, verified)) {
    result = await fillBatch(query, batch, verified, upstream, deps, epochMs);
  }
  const after = await deps.verifyWorks(query, LAUNCH_WORK_IDS);
  if (after.size === LAUNCH_WORK_IDS.length) await publishWhenWhole(query, store, deps);
  return result;
}

/** A slot pass that changed nothing reports zeroes; a batch that ran reports its own counts. */
function noWork(): LaunchSlotResult {
  return { attempted: 0, ingested: 0, skipped: 0, failed: 0 };
}

/** Whether every work of every batch before this one is verified (batch A gates on nothing). */
function priorsComplete(batch: LaunchBatch, verified: ReadonlySet<string>): boolean {
  return priorBatchesOf(batch).every((prior) => prior.bangumiIds.every((id) => verified.has(id)));
}

/**
 * Run today's batch for its missing works — once. Any existing row for this
 * date+slot means the slot already fired: a duplicate delivery converges on
 * the claim, and a partial or failed run waits for tomorrow's slot rather
 * than re-hammering the day.
 */
async function fillBatch(
  query: CatalogPrisma,
  batch: LaunchBatch,
  verified: ReadonlySet<string>,
  upstream: UpstreamAccess,
  deps: LaunchSlotDependencies,
  epochMs: number,
): Promise<LaunchSlotResult> {
  const missing = batch.bangumiIds.filter((id) => !verified.has(id));
  if (missing.length === 0) return noWork();
  const runId = launchRunId(utcDateOf(epochMs), batch.slot);
  const existing = await deps.readSlotStatus(query, runId);
  if (existing !== null) {
    console.log(`[launch] slot ${batch.slot} already ran today as ${runId} (${existing}); missing works wait for the next UTC day`);
    return noWork();
  }
  const result = await deps.runBatch(query, runId, missing, upstream);
  console.log(
    `[launch] batch ${batch.slot} run ${runId}: attempted=${String(result.attempted)} ingested=${String(result.ingested)} failed=${String(result.failed)}`,
  );
  return result;
}

/** Publish when the fill is whole: keyed to the final batch's durable run so a retry replays. */
async function publishWhenWhole(
  query: CatalogPrisma,
  store: ObjectStore | null,
  deps: LaunchSlotDependencies,
): Promise<void> {
  if (store === null) {
    console.error("[launch] all 21 works verified but no snapshot store is configured; publication waits");
    return;
  }
  const finalRun = await deps.readFinalRun(query);
  if (finalRun === null) {
    console.error("[launch] all 21 works verified but no batch C run row exists; publication key is unknown");
    return;
  }
  const result = await deps.publish(query, store, finalRun.runId, finalRun.startedAt);
  if (result.status !== "published") {
    console.error(`[launch] publication not activated (${result.status}): ${result.reason}`);
    return;
  }
  console.log(`[launch] snapshot ${result.snapshot.snapshotId} active (replayed=${String(result.replayed)})`);
  await deps.gc(store);
}

/**
 * The works carrying committed publishable points: one grouped read over the
 * points table, valid coordinates only — the same specification the publish
 * quality gate applies (`../publish/spot-coordinates`), so a work that
 * verifies here cannot come back empty from the gate later.
 */
export async function verifyLaunchWorks(
  query: CatalogPrisma,
  bangumiIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (bangumiIds.length === 0) return new Set();
  const pointRows = await query.executor.query(pointCoordinatesPlan(query, bangumiIds));
  const provenanceRows = await query.executor.query(provenancePlan(query, bangumiIds));
  const withProvenance = new Set(provenanceRows.map((row) => row.work_id).filter((id): id is string => id !== null));
  const withPoints = worksWithValidPoints(pointRows);
  return new Set([...withPoints].filter((id) => withProvenance.has(id)));
}

/** The works owning at least one point whose coordinates are publishable. */
function worksWithValidPoints(rows: readonly PointCoordinateRow[]): ReadonlySet<string> {
  const owners = new Set<string>();
  for (const row of rows) {
    if (row.bangumi_id !== null && isPublishableSpotCoordinates({ latitude: row.latitude, longitude: row.longitude })) {
      owners.add(row.bangumi_id);
    }
  }
  return owners;
}

/** One point row's owner and generated coordinates, the verification's read shape. */
interface PointCoordinateRow {
  readonly bangumi_id: string | null;
  readonly latitude: number;
  readonly longitude: number;
}

/** The launch works' point coordinates; validity is applied per row in the caller, against the gate's own specification. */
function pointCoordinatesPlan(query: CatalogPrisma, bangumiIds: readonly string[]): SqlOrmPlan<PointCoordinateRow> {
  return query.builder.public.points
    .select((fields) => ({ bangumi_id: fields.bangumi_id, latitude: fields.latitude, longitude: fields.longitude }))
    .where((fields, match) => match.in(fields.bangumi_id, [...bangumiIds]))
    .build();
}

/** The launch works carrying a work-scoped provenance row (raw, history and enrich evidence committed). */
function provenancePlan(query: CatalogPrisma, bangumiIds: readonly string[]): SqlOrmPlan<{ work_id: string | null }> {
  return query.builder.public.catalog_provenance
    .select("work_id")
    .where((fields, match) => match.and(
      match.eq(fields.scope, "work"),
      match.in(fields.work_id, [...bangumiIds]),
    ))
    .build();
}

/** A launch slot's durable run status, or null when its row does not exist. */
export async function readLaunchSlotStatus(query: CatalogPrisma, runId: string): Promise<string | null> {
  const snapshot = await readRunRow(query, runId);
  return snapshot === null ? null : snapshot.status;
}

/**
 * The final batch's most recent durable run: batch C rows carry the `-c`
 * suffix, and the latest by start time is the publication's stable key.
 * `started_at` reads back through the timestamptz codec's ISO form, which is
 * the exact createdAt a replayed publish must reproduce.
 */
export async function readLatestLaunchRun(
  query: CatalogPrisma,
): Promise<{ runId: string; startedAt: string } | null> {
  const rows = await query.executor.query(latestLaunchRunPlan(query));
  const first = rows[0];
  if (first === undefined) return null;
  return { runId: first.run_id, startedAt: first.started_at };
}

/** The newest batch-C launch run row, by the database's own start stamp. */
function latestLaunchRunPlan(query: CatalogPrisma): SqlOrmPlan<{ run_id: string; started_at: string }> {
  return query.builder.public.catalog_runs
    .select((fields, fns) => ({
      run_id: fields.run_id,
      started_at: fns.raw`coalesce(${fields.started_at}::text, '')`.returns("pg/text@1"),
    }))
    .where((fields, fns) => fns.raw`${fields.run_id} like 'launch-%-c'`.returns("pg/bool@1"))
    .orderBy("started_at", { direction: "desc" })
    .limit(1)
    .build();
}

/**
 * Ingest one batch's missing works through the durable daily-run machinery.
 *
 * The batch is SERIAL per work, bounded by the batch deadline the pass hands
 * in, and it stops cleanly on the first failure: a source refusal, an empty
 * or unverifiable answer, an ownership conflict or the deadline means the
 * fill waits for the next day rather than burning the batch into partial
 * rows. The run protocol's own accounting records what happened; the stop is
 * an `exhausted` outcome for every work after the failure, which the protocol
 * treats exactly like a spent budget — a stop, never a failure of the works
 * that never started.
 */
export async function runLaunchBatch(
  query: CatalogPrisma,
  runId: string,
  missing: readonly string[],
  upstream: UpstreamAccess,
  epochMs: number = Date.now(),
): Promise<LaunchSlotResult> {
  const tiered: readonly TieredWork[] = missing.map((bangumiId) => ({ bangumiId, tier: "high" as const, lastIngestedAtMs: null }));
  const bounded: UpstreamAccess = { ...upstream, signal: launchBatchSignal(upstream.signal) };
  const ports = stopAfterFirstFailure(catalogPorts(query, runId, LAUNCH_RUN_POLICY.keepHistory, bounded, LAUNCH_RUN_POLICY.staleRunningMs));
  const snapshot = await runDailyIngestWith(ports, {
    runId,
    epochMs,
    discovery: [],
    knownIds: new Set<string>(),
    tiered,
    policy: LAUNCH_RUN_POLICY,
  });
  return tallyOf(snapshot);
}

/** Wrap the run ports so the first failed or empty work stops the batch. */
function stopAfterFirstFailure(ports: RunPorts): RunPorts {
  let stopped = false;
  return {
    ...ports,
    ingestWork: async (bangumiId, tier, budget) => {
      if (stopped) return { outcome: "exhausted" };
      const outcome = await ports.ingestWork(bangumiId, tier, budget);
      if (outcome.outcome !== "ingested") stopped = true;
      return outcome;
    },
  };
}

/**
 * Fold a finished batch snapshot into the dispatcher's accounting shape. The
 * attempt count is the budget the batch spent — the run protocol spends its
 * work dimension once per started work, however the work ended — because a
 * fetch-level failure is not a ledger failure (it is the source's tally, not
 * the pipeline's), and counting ledger entries would undercount the batch.
 */
function tallyOf(snapshot: { published: Record<string, number>; failures: readonly unknown[]; budgetUsed: { workUsed: number } }): LaunchSlotResult {
  const ingested = Object.keys(snapshot.published).length;
  const attempted = snapshot.budgetUsed.workUsed;
  return { attempted, ingested, skipped: 0, failed: Math.max(attempted - ingested, 0) };
}

/** The launch publication: the publish pipeline under the launch validator. */
export async function publishLaunchSnapshot(
  query: CatalogPrisma,
  store: ObjectStore,
  sourceRunId: string,
  createdAt: string,
): Promise<PublishResult> {
  return publishSnapshot({ query, store }, { sourceRunId, createdAt }, launchValidation);
}

/**
 * The launch candidate validation: the publish pipeline's own allowlist and
 * object checks, plus the fill's three guarantees —
 *
 *   1. every one of the 21 launch works carries at least one point row IN THE
 *      CANDIDATE — the export is already past the quality gate, so a work
 *      whose rows the gate rejected is empty here and the publish refuses;
 *   2. all six exported object kinds are present;
 *   3. referential integrity: no point or provenance row references a work
 *      the candidate does not export.
 */
export async function launchValidation(
  export_: Parameters<typeof validateExport>[0],
): Promise<ValidationVerdict> {
  const base = await validateExport(export_);
  if (!base.valid) return base;
  const kinds = new Set(export_.objects.map((object) => object.kind));
  const missing = REQUIRED_KINDS.filter((kind) => !kinds.has(kind));
  if (missing.length > 0) return { valid: false, reason: "candidate missing object kinds: " + missing.join(", ") };
  return Promise.resolve(verifyLaunchCandidateRows(export_));
}

/** The six object kinds every snapshot carries. */
const REQUIRED_KINDS: readonly ExportKind[] = ["works", "points", "aliases", "series", "provenance", "media"];

/** The row-level launch guarantees over the candidate's own objects. */
function verifyLaunchCandidateRows(
  export_: Parameters<typeof validateExport>[0],
): ValidationVerdict {
  const workIds = new Set(rowsOf(export_, "works").map((row) => row.id).filter(isString));
  const pointOwners = rowsOf(export_, "points").map((row) => row.bangumiId).filter(isString);
  const provenanceOwners = rowsOf(export_, "provenance").map((row) => row.workId).filter(isString);
  for (const id of LAUNCH_WORK_IDS) {
    if (!workIds.has(id)) return { valid: false, reason: "launch work missing from candidate: " + id };
    if (!pointOwners.includes(id)) {
      return { valid: false, reason: "launch work carries no publishable point in candidate: " + id };
    }
  }
  const strayPoint = pointOwners.find((owner) => !workIds.has(owner));
  if (strayPoint !== undefined) return { valid: false, reason: "point references unexported work: " + strayPoint };
  const strayProvenance = provenanceOwners.find((owner) => !workIds.has(owner));
  if (strayProvenance !== undefined) return { valid: false, reason: "provenance references unexported work: " + strayProvenance };
  return { valid: true };
}

/** Narrow an exported row field to a string reference (ids are strings throughout the catalog). */
function isString(value: unknown): value is string {
  return typeof value === "string";
}

/** Decode one object kind's rows from the candidate's bytes at this boundary. */
function rowsOf(export_: Parameters<typeof validateExport>[0], kind: ExportKind): readonly Record<string, unknown>[] {
  const object = export_.objects.find((entry) => entry.kind === kind);
  if (object === undefined) return [];
  return JSON.parse(new TextDecoder().decode(object.body)) as readonly Record<string, unknown>[];
}

/** The batch deadline signal: the pass's own deadline combined with the per-batch one. */
export function launchBatchSignal(passSignal: AbortSignal | undefined): AbortSignal {
  const batchDeadline = AbortSignal.timeout(LAUNCH_BATCH_DEADLINE_MS);
  if (passSignal === undefined) return batchDeadline;
  return anySignal([passSignal, batchDeadline]);
}

/** Abort when either input aborts; `AbortSignal.any` where the runtime has it, a manual relay otherwise. */
function anySignal(signals: readonly AbortSignal[]): AbortSignal {
  const anyFn = (AbortSignal as unknown as { any?: (inputs: readonly AbortSignal[]) => AbortSignal }).any;
  if (typeof anyFn === "function") return anyFn(signals);
  const controller = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      break;
    }
    signal.addEventListener("abort", () => { controller.abort(signal.reason); }, { once: true });
  }
  return controller.signal;
}
