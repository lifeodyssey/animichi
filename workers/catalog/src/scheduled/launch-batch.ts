/**
 * The launch batch's durable executor (`./launch-catalog` owns the pass-level
 * orchestration and the release-mode switch): the exactly-once atomic claim,
 * the bounded upstream retry policy over the daily run machinery, and
 * the batch deadline signal.
 */
import type { SqlOrmPlan } from "@prisma/orm-postgres/relational-core/types";
import type { CatalogPrisma } from "../db/prisma";
import { catalogPorts } from "../ingest/catalog-daily-run";
import { runDailyIngestWith, type RunClaim, type RunPolicy, type RunPorts, type RunWorkOutcome } from "../ingest/daily-run";
import type { UpstreamAccess } from "../ingest/sources";
import { claimLaunchAttempt } from "../ingest/launch-attempts";
import { reserveLaunchWorkAttempt } from "../ingest/launch-budget";
import type { LaunchReason, LaunchWorkFailure } from "../settlement/launch-slot-event";
import { dailyPolicy, utcDateOf } from "../operational-config";
import { LAUNCH_BATCH_DEADLINE_MS } from "../ingest/launch-works";
import { readRunRow } from "../ingest/run-store";
import type { LaunchBatch } from "../ingest/launch-works";
import type { LaunchSlotResult } from "./launch-catalog";

/**
 * The launch batch run's policy, derived from the daily run's production
 * policy with exactly the batch's overrides: only its own works (no discovery
 * growth), one pass of the batch (seven works / two logical requests each).
 */
const LAUNCH_RUN_POLICY: RunPolicy = {
  ...dailyPolicy(),
  newWorkCap: 0,
  sourceFailures: "record-and-stop-on-refusal",
  budget: { workLimit: 7, requestLimit: 14 },
};

const LAUNCH_UPSTREAM_RETRY = {
  attempts: 2,
  retryableStatus: (status: number) => status === 408 || (status >= 500 && status < 600),
};

interface BatchExecution {
  query: CatalogPrisma;
  runId: string;
  upstream: UpstreamAccess;
  nowMs: () => number;
  reason?: LaunchReason;
  failedWorks: LaunchWorkFailure[];
}

/** The transaction ends before any external call. The winner hands its
 * existing lease to the daily protocol and never tries a second insert. */
export async function runLaunchBatch(
  query: CatalogPrisma, runId: string, missing: readonly string[], upstream: UpstreamAccess,
  epochMs: number = Date.now(), nowMs: () => number = () => epochMs,
): Promise<LaunchSlotResult> {
  const allocation = await claimLaunchAttempt(query, runId, missing.length);
  if ("reason" in allocation) return { attempted: 0, ingested: 0, skipped: 0, failed: 0, ...allocation };
  const bounded = { ...upstream, signal: launchBatchSignal(upstream.signal), retry: LAUNCH_UPSTREAM_RETRY };
  const batch: BatchExecution = { query, runId, upstream: bounded, nowMs, failedWorks: [] };
  const ports = preClaimedPorts(batch, allocation.claim);
  const tiered = missing.map((bangumiId) => ({ bangumiId, tier: "high" as const, lastIngestedAtMs: null }));
  const snapshot = await runDailyIngestWith(ports, { runId, epochMs, tiered, discovery: [], knownIds: new Set(), policy: LAUNCH_RUN_POLICY });
  const ingested = Object.keys(snapshot.published).length;
  const attempted = snapshot.budgetUsed.workUsed;
  return { attempted, ingested, skipped: 0, failed: attempted - ingested, claimed: true, reclaimed: allocation.reclaimed,
    reason: batch.reason, failedWorks: batch.failedWorks, runId };
}

function preClaimedPorts(batch: BatchExecution, claim: RunClaim): RunPorts {
  const { query, runId, upstream } = batch;
  const base = catalogPorts(query, runId, LAUNCH_RUN_POLICY.keepHistory, upstream, LAUNCH_RUN_POLICY.staleRunningMs);
  return {
    ...base,
    readRun: () => Promise.resolve(null),
    beginRun: () => Promise.resolve(claim),
    ingestWork: meteredIngest(batch, base.ingestWork),
  };
}

function meteredIngest(batch: BatchExecution, ingest: RunPorts["ingestWork"]): RunPorts["ingestWork"] {
  return async (id, tier, budget) => {
    if (batch.upstream.signal?.aborted) return stop(batch, "deadline");
    const reservation = await reserveLaunchWorkAttempt(batch.query, utcDateOf(batch.nowMs()), id, batch.runId);
    if (reservation === "denied") return stop(batch, "daily_attempt_budget");
    const result = await ingest(id, tier, budget);
    if (result.outcome !== "ingested") recordFailure(batch, id, result);
    return result;
  };
}

function stop(batch: BatchExecution, reason: LaunchReason): RunWorkOutcome {
  batch.reason = reason;
  return { outcome: "exhausted" };
}

function recordFailure(batch: BatchExecution, bangumiId: string, result: Exclude<RunWorkOutcome, { outcome: "ingested" }>): void {
  if (result.outcome === "exhausted") {
    batch.reason = batch.upstream.signal?.aborted ? "deadline" : "distinct_admission_denied";
    return;
  }
  const stage = result.outcome === "pipelineFailed" ? result.stage : "fetch";
  batch.reason = result.outcome === "fetchFailed" && result.systemRefusal
    ? (result.egressCeiling ? "egress_ceiling" : "egress_refused") : "work_failures";
  batch.failedWorks.push({ bangumiId, stage, reasonCode: batch.reason });
}

/**
 * Whether THIS pass leaves a settlement scan at all — and what it may count.
 * A scan exists only for a pass that EXECUTED: the atomic claim won and the
 * batch ran (its run is the day+slot claim it made), or the one explicit
 * exception — Batch C firing a publish retry over an already-whole fill,
 * which binds its readback to the real committed Batch-C run. A lost claim
 * reports nothing: the winner's settlement is the truth of that run, and a
 * loser's zero row would only falsify it. A slot gated on an incomplete
 * prior batch reports nothing either: nothing ran, so there is nothing to
 * settle. The works the readback counts are always the publish-VERIFIED
 * subset, never the raw batch list.
 */
export function settlementScan(
  batch: LaunchBatch,
  executedRunId: string | undefined,
  missingCount: number,
  publication: { runId: string; startedAt: string } | null,
  publishVerified: readonly string[],
): NonNullable<LaunchSlotResult["scan"]> | undefined {
  const batchLetter = batch.slot.toUpperCase() as "A" | "B" | "C";
  if (executedRunId !== undefined) {
    return { batch: batchLetter, runId: executedRunId, missing: missingCount, works: publishVerified };
  }
  if (missingCount === 0 && batch.slot === "c" && publication !== null) {
    return { batch: batchLetter, runId: publication.runId, missing: 0, works: publishVerified };
  }
  return undefined;
}

/**
 * The batch deadline signal: the pass's own deadline combined with the
 * per-batch one, through the platform's `AbortSignal.any` — the workers
 * runtime has it, the tests run on it, and nothing here maintains a relay of
 * its own.
 */
export function launchBatchSignal(passSignal: AbortSignal | undefined): AbortSignal {
  const batchDeadline = AbortSignal.timeout(LAUNCH_BATCH_DEADLINE_MS);
  if (passSignal === undefined) return batchDeadline;
  return AbortSignal.any([passSignal, batchDeadline]);
}


/**
 * The final batch's most recent durable run: batch C rows carry the `-c`
 * suffix, and the latest by start time is the publication's stable key.
 * `started_at` reads back through the column's own `pg/timestamptz-string@1`
 * codec — strict ISO-8601 — which is the exact createdAt a replayed publish
 * must reproduce. Casting to `::text` instead returned Postgres' display
 * form (`"2026-12-28 08:17:00+00"`), a string downstream snapshot readers
 * cannot parse back into the publish's timestamp shape.
 */
export async function readLatestLaunchRun(
  query: CatalogPrisma,
): Promise<{ runId: string; startedAt: string } | null> {
  const rows = await query.executor.query(latestLaunchRunPlan(query));
  const newest = rows[0];
  if (newest === undefined) return null;
  return { runId: newest.run_id, startedAt: newest.started_at ?? "" };
}

/**
 * The newest genuine batch-C launch run row, selected AND ordered by the
 * database and answered as at most ONE row: the readback takes that row as-is,
 * so no in-memory filter or sort can disagree with the plan, and a growing
 * launch history is never fetched whole to find it.
 *
 * The predicate is `parseLaunchRunId`'s SHAPE for slot C, restated in the
 * regex dialect Postgres evaluates, so a growing history is narrowed in the
 * database rather than in memory (`launch-run-readback.integration.test.ts`
 * pins the query against the keys that shape rejects). Calendar validity is
 * not re-checked here: every launch id is minted by `launchAttemptRunId`,
 * which throws on a key `parseLaunchRunId` rejects, so no row the launch path
 * can write qualifies differently under the two.
 *
 * Ties on the start stamp break by attempt NUMBER, not by the id's text: the
 * tenth attempt (`-r10`) outranks the ninth (`-r9`), and ordering the ids as
 * strings put the ninth first. The id stays the final tiebreak, so the key is
 * still total-ordered for any pair of rows.
 */
function latestLaunchRunPlan(query: CatalogPrisma): SqlOrmPlan<{ run_id: string; started_at: string | null }> {
  return query.builder.public.catalog_runs
    .select((fields) => ({
      run_id: fields.run_id,
      started_at: fields.started_at,
    }))
    .where((fields, fns) => fns.raw`${fields.run_id} ~ '^launch-[0-9]{4}-[0-9]{2}-[0-9]{2}-c(-r([2-9]|[1-9][0-9]+))?$'`.returns("pg/bool@1"))
    .orderBy("started_at", { direction: "desc", nulls: "last" })
    .orderBy((fields, fns) => fns.raw`coalesce(substring(${fields.run_id} from '-r([0-9]+)$')::int, 1)`.returns("pg/int4@1"), { direction: "desc" })
    .orderBy("run_id", { direction: "desc" })
    .limit(1)
    .build();
}

/** The durable run-row read the launch tests and passes share. */
export async function readLaunchSlotStatus(query: CatalogPrisma, runId: string): Promise<string | null> {
  const snapshot = await readRunRow(query, runId);
  return snapshot === null ? null : snapshot.status;
}
