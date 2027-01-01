/**
 * Run persistence over catalog_runs (#1006 AC1).
 *
 * A run row keyed by a STABLE run id records the discovered targets, per-source
 * outcomes, budget use, failures, completion state, and a numeric "published"
 * marker per work as JSONB snapshots. The marker sits in `published_versions`,
 * named for the version it held until the publish stopped minting one; rows
 * written before then still hold versions. readRun / beginRun / recordRun are
 * the idempotent gate + transitions; every statement is a builder plan on the
 * request's runtime ({@link CatalogPrisma}), so retries never issue raw SQL.
 *
 * `beginRun` is the run's singleflight gate, and it is the one write here the
 * conflict clause does not serve: the gate has to leave a live run untouched,
 * which is `ON CONFLICT … DO UPDATE … WHERE` and the Postgres renderer emits no
 * conflict predicate. It is stated as the pair that predicate means — UPDATE the
 * row when it is claimable, else INSERT it — with the unique key deciding the
 * race between two callers that both found no row.
 */
import type { JsonValue } from "@prisma/orm-postgres/contract/types";
import type { SqlOrmPlan } from "@prisma/orm-postgres/relational-core/types";
import type { CatalogPrisma } from "../db/prisma";
import { appendJsonbEntries, atServerNow, insertOrIgnore } from "../db/plans";
import { asJsonValue } from "../db/json";
import { isUniqueViolation } from "../db/pg-error";
import type { RunClaim, RunLease, RunLedgerEntry, RunSnapshot } from "./daily-run";
import { parseFailures, parsePublished, parseStartedAt, snapshotOf, type RunRow } from "./run-decode";


/** The ledger entry a stale-to-failed mark appends: the reclaim itself, naming no work. */
const RECLAIM_ENTRY = [{ stage: "reclaim", reason: "stale-reclaimed" }];

/** Read the recorded run snapshot, or null when no run exists for the id. */
export async function readRunRow(query: CatalogPrisma, runId: string): Promise<RunSnapshot | null> {
  const rows = await query.executor.query(readPlan(query, runId));
  const [first] = rows;
  return first === undefined ? null : snapshotOf(first);
}

/** The SELECT of status, reclaim signals and the failure ledger for one run id. */
function readPlan(query: CatalogPrisma, runId: string): SqlOrmPlan<RunRow> {
  return query.builder.public.catalog_runs
    .select("status", "started_at", "published_versions", "failures")
    .where((fields, match) => match.eq(fields.run_id, runId))
    .build();
}

/**
 * Atomically reserve the run row; returns the takeover's AUTHORITATIVE claim —
 * the lease plus the published markers and failure ledger as the row carries
 * them at the moment of the claim — or false when another invocation owns it.
 *
 * The readback is the whole point of the RETURNING clause: a retry that read
 * the row before a concurrent attempt rewrote it must never plan its run from
 * that stale snapshot. What it computes with — the remaining cap, the works to
 * skip, the ledger it appends to — is what the claim hands it here.
 */
export async function beginRunRow(query: CatalogPrisma, runId: string): Promise<RunClaim | false> {
  const [reclaimed] = await query.executor.query(reclaimPlan(query, runId));
  if (reclaimed !== undefined) return claimOf(reclaimed);
  return insertRun(query, runId);
}

/**
 * Claim a run row STRICTLY by first insert: the caller wins only when no row
 * of this id exists in any state, and loses the moment one does — running,
 * partial, failed or complete alike. This is the launch slot batch's
 * exactly-once-per-day claim (`../scheduled/launch-catalog`): a slot that
 * fired at all today never runs again today, so the UPDATE takeover of
 * `beginRunRow` — correct for the resumable daily run — is exactly what this
 * path must NOT do. Same-day resume semantics for `daily-*` rows are
 * untouched: nothing else calls this.
 */
export async function claimRunRowExclusive(query: CatalogPrisma, runId: string): Promise<RunClaim | false> {
  return insertRun(query, runId);
}

/** The authoritative claim of a row the takeover wrote: lease plus the content it must plan from. */
function claimOf(row: { started_at: string | null; published_versions: unknown; failures: unknown }): RunClaim {
  return {
    lease: leaseOf(row.started_at),
    published: parsePublished(row.published_versions),
    failures: parseFailures(row.failures),
  };
}

/**
 * The lease a claimed row hands back: the parsed start plus the raw persisted
 * form the fencing write compares. The form is the driver's: a string it hands
 * through verbatim, a Date normalized to its ISO form — either way an exact,
 * opaque token the completion write compares without reinterpreting.
 */
function leaseOf(startedAt: string | null): RunLease {
  return { atMs: parseStartedAt(startedAt), key: leaseKeyOf(startedAt) };
}

/** The fencing token's canonical string form; null when the row stamped nothing. */
function leaseKeyOf(startedAt: unknown): string | null {
  if (typeof startedAt === "string" && startedAt.length > 0) return startedAt;
  if (startedAt instanceof Date && !Number.isNaN(startedAt.getTime())) return startedAt.toISOString();
  return null;
}

/**
 * Reclaim a run row that is not already running. This is the `setWhere` half of
 * the deleted `ON CONFLICT (run_id) DO UPDATE … WHERE status <> 'running'`,
 * except for `started_at`: the takeover RE-STAMPS it with the database clock,
 * because the lease the staleness threshold measures and the publish replays
 * belongs to the reclaiming attempt. Keeping the dead attempt's start time
 * would hand the new owner a clock already hours old — the run's snapshot
 * would be born stale, and the idempotent publish's createdAt would name the
 * dead attempt's moment instead of the run that actually produced it.
 */
function reclaimPlan(query: CatalogPrisma, runId: string): SqlOrmPlan<{ run_id: string; started_at: string | null; published_versions: unknown; failures: unknown }> {
  const update = query.builder.public.catalog_runs
    .update({ status: "running" })
    .where((fields, match) => match.and(
      match.eq(fields.run_id, runId),
      match.ne(fields.status, "running"),
      // A completed day is never claimed again: the retry that raced the
      // completion write must lose its claim, exactly as one racing a live run.
      match.ne(fields.status, "complete"),
    ))
    .returning("run_id", "started_at", "published_versions", "failures")
    .build();
  return atServerNow(update, ["started_at"]);
}

/** Start a run that has no row yet. A unique-key clash means another caller got there first. */
async function insertRun(query: CatalogPrisma, runId: string): Promise<RunClaim | false> {
  const plan = atServerNow(
    query.builder.public.catalog_runs
      .insert([{ run_id: runId, status: "running" }])
      .returning("run_id", "started_at", "published_versions", "failures")
      .build(),
    ["started_at"],
  );
  try {
    const [row] = await query.executor.query(insertOrIgnore(plan));
    return row === undefined ? false : claimOf(row);
  } catch (error) {
    if (isUniqueViolation(error)) return false;
    throw error;
  }
}

/**
 * Persist the full snapshot over the run row, fenced to the lease the attempt
 * was granted; true when the write hit. A false answer is the fencing doing
 * its job: the row stopped being this attempt's lease, so nothing was written
 * and the caller must not treat its local outcome as the run's.
 */
export async function recordRunRow(query: CatalogPrisma, runId: string, snapshot: RunSnapshot, lease: RunLease): Promise<boolean> {
  const rows = await query.executor.query(recordPlan(query, runId, snapshot, lease));
  return rows.length > 0;
}

/**
 * UPDATE the run row with the serialized snapshot — but only while the row
 * still carries the lease this attempt was granted. The fencing is the whole
 * point of the lease: an attempt whose claim a concurrent retry displaced (a
 * worker evicted mid-ingest, its row reclaimed as stale) must never overwrite
 * the owner's completion, so a lease mismatch turns the write into a no-op
 * rather than a clobber.
 */
function recordPlan(query: CatalogPrisma, runId: string, snapshot: RunSnapshot, lease: RunLease): SqlOrmPlan<{ run_id: string }> {
  const terminal = isTerminal(snapshot.status);
  const update = query.builder.public.catalog_runs
    .update({
      status: snapshot.status,
      targets: snapshot.targets === null ? null : asJsonValue(snapshot.targets),
      source_outcomes: asJsonValue(snapshot.sources),
      budget_used: {
        workUsed: snapshot.budgetUsed.workUsed,
        requestUsed: snapshot.budgetUsed.requestUsed,
        firstExhausted: snapshot.firstExhausted,
      },
      failures: recordedLedger(snapshot.failures),
      published_versions: asJsonValue(snapshot.published),
      finished_at: null,
    })
    .where((fields, match) => match.and(
      match.eq(fields.run_id, runId),
      // Still running: a row the stale-to-failed mark already sealed is a
      // run this attempt no longer owns, lease or no lease — between the mark
      // and the takeover's re-stamp the row still carries the exact timestamp
      // the zombie's lease names, and without this guard its write lands.
      match.eq(fields.status, "running"),
      lease.key === null
        ? match.raw`${fields.started_at} is null`.returns("pg/bool@1")
        : match.raw`${fields.started_at} = ${lease.key}::timestamptz`.returns("pg/bool@1"),
    ))
    .returning("run_id")
    .build();
  // A terminal snapshot stamps the finish; a run still going clears it. The
  // stamp is the database's own clock, so it is applied as a plan repair rather
  // than bound as a value.
  return terminal ? atServerNow(update, ["finished_at"]) : update;
}

/** Whether a run status is one a run does not leave. */
function isTerminal(status: RunSnapshot["status"]): boolean {
  return status !== "running" && status !== "pending";
}

/**
 * Mark a stale run failed before a retry re-runs it, recording the ledger the
 * protocol carries. The write applies ONLY while the row is still the stale
 * running one the caller observed: staleness is measured by the database's own
 * clock against the same threshold the protocol uses, so a concurrent retry
 * that already took the row over is never marked failed out from under its
 * live owner — the loser's update matches nothing and its takeover loses at
 * the claim instead.
 */
export async function markRunFailedRow(
  query: CatalogPrisma,
  runId: string,
  staleRunningMs: number,
): Promise<boolean> {
  const rows = await query.executor.query(failPlan(query, runId, staleRunningMs));
  return rows.length === 1;
}

/**
 * UPDATE the row to failed while it is still the stale running one, appending
 * the reclaim entry to the row's own ledger atomically.
 *
 * The append is the cross-generation guarantee: a replacement ledger would be
 * the caller's stale read — a retry that observed the row generations ago
 * would silently drop every failure a meanwhile attempt recorded. Appending
 * to whatever the row carries at the instant the statement executes loses
 * nothing, and the ledger the takeover then reads back is the row's own.
 */
function failPlan(query: CatalogPrisma, runId: string, staleRunningMs: number): SqlOrmPlan {
  const staleSeconds = Math.floor(staleRunningMs / 1000);
  const update = query.builder.public.catalog_runs
    .update({ status: "failed" })
    .where((fields, match) => match.and(
      match.eq(fields.run_id, runId),
      match.eq(fields.status, "running"),
      // A missing start reads as infinitely old, exactly as the protocol's own staleness check reads it.
      match.raw`coalesce(${fields.started_at}, '-infinity') < now() - make_interval(secs => ${staleSeconds})`.returns("pg/bool@1"),
    ))
    .returning("run_id")
    .build();
  return atServerNow(appendJsonbEntries(update, "failures", RECLAIM_ENTRY), ["finished_at"]);
}

/**
 * The ledger as the `failures` column records it: an unrecognised element goes
 * back as the value it was read as. The column is jsonb, so that value keeps no
 * key order or whitespace, and its numbers pass through JavaScript: an integer
 * above 2^53, a `-0` or a `1.0` may not come back as it was written.
 */
function recordedLedger(entries: readonly RunLedgerEntry[]): JsonValue {
  return asJsonValue(entries.map((entry) => ("unrecognised" in entry ? entry.unrecognised : entry)));
}
