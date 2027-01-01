/**
 * The launch batch's durable executor (`./launch-catalog` owns the pass-level
 * orchestration and the release-mode switch): the exactly-once atomic claim,
 * the bounded upstream retry policy over the daily run machinery, and
 * the batch deadline signal.
 */
import type { SqlOrmPlan } from "@prisma/orm-postgres/relational-core/types";
import type { CatalogPrisma } from "../db/prisma";
import { catalogPorts } from "../ingest/catalog-daily-run";
import { runDailyIngestWith, type RunClaim, type RunPolicy, type RunPorts } from "../ingest/daily-run";
import type { UpstreamAccess } from "../ingest/sources";
import type { TieredWork } from "../ingest/tiers";
import { dailyPolicy, utcDateOf } from "../operational-config";
import { LAUNCH_BATCH_DEADLINE_MS, launchRunId } from "../ingest/launch-works";
import { claimRunRowExclusive, readRunRow } from "../ingest/run-store";
import type { LaunchBatch } from "../ingest/launch-works";
import type { LaunchSlotDependencies, LaunchSlotResult } from "./launch-catalog";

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

/** A declined or empty batch reports zeroes — the dispatcher's no-op accounting shape. */
function noWork(): LaunchSlotResult {
  return { attempted: 0, ingested: 0, skipped: 0, failed: 0 };
}

/**
 * Run today's batch for its missing works — once. The exactly-once claim is
 * the atomic first insert inside `runBatch`: no pre-read participates, so two
 * deliveries that both read nothing cannot both proceed — the second insert
 * hits the existing row and the delivery reports a slot already fired with
 * ZERO upstream calls, whatever status the row carries.
 */
export async function fillBatch(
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
  const result = await deps.runBatch(query, runId, missing, upstream);
  console.log(
    `[launch] batch ${batch.slot} run ${result.runId ?? runId}: attempted=${String(result.attempted)} ingested=${String(result.ingested)} failed=${String(result.failed)}`,
  );
  if (!result.claimed) return result;
  return { ...result, runId: result.runId ?? runId };
}

/**
 * Ingest one batch's missing works through the durable daily-run machinery,
 * claimed once per run ID. Duplicate deliveries lose the atomic insert
 * before spending any upstream requests, regardless of row status.
 *
 * Inside the winner, the run protocol drives with ports adapted to the
 * already-claimed row: the pre-insert means the protocol's own read/resume
 * path must not see it (the row reads as a fresh `running` row owned by no
 * lease it holds), so `readRun` reports nothing and `beginRun` hands back the
 * claim the insert returned; the completion write is the protocol's own
 * fenced `recordRun`, so a displaced lease still cannot clobber the row.
 *
 * A system refusal stops the serial batch after recording the failed work.
 */
export async function runLaunchBatch(
  query: CatalogPrisma,
  runId: string,
  missing: readonly string[],
  upstream: UpstreamAccess,
  epochMs: number = Date.now(),
): Promise<LaunchSlotResult> {
  const claim = await claimRunRowExclusive(query, runId);
  if (claim === false) {
    console.log(`[launch] attempt already claimed as ${runId}`);
    return noWork();
  }
  const tiered: readonly TieredWork[] = missing.map((bangumiId) => ({ bangumiId, tier: "high" as const, lastIngestedAtMs: null }));
  const bounded: UpstreamAccess = { ...upstream, signal: launchBatchSignal(upstream.signal), retry: LAUNCH_UPSTREAM_RETRY };
  const base = catalogPorts(query, runId, LAUNCH_RUN_POLICY.keepHistory, bounded, LAUNCH_RUN_POLICY.staleRunningMs);
  const ports = preClaimedPorts(base, claim);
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

/**
 * Adapt the durable ports to the already-claimed row: the insert owns the
 * claim, so the protocol's read never sees the fresh `running` row it would
 * misread as another invocation's live run, and its `beginRun` answers with
 * the claim the atomic insert already produced. `readRun` still serves the
 * protocol's post-write re-read — the lease-loss path reads the row's
 * authoritative state through `recordRun`'s fencing, not this port.
 */
function preClaimedPorts(base: RunPorts, claim: RunClaim): RunPorts {
  return {
    ...base,
    readRun: () => Promise.resolve(null),
    beginRun: () => Promise.resolve(claim),
  };
}

/** One unit of work is charged per started work regardless of transport retries. */
function tallyOf(snapshot: { published: Record<string, number>; budgetUsed: { workUsed: number } }): LaunchSlotResult {
  const ingested = Object.keys(snapshot.published).length;
  const attempted = snapshot.budgetUsed.workUsed;
  return { attempted, ingested, skipped: 0, failed: Math.max(attempted - ingested, 0), claimed: true };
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
