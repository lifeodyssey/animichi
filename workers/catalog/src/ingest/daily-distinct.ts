/**
 * The distinct-work UTC-day ledger coordinating every normal-mode ingest path
 * under the egress service's 35-distinct-works-per-UTC-day ceiling (#1792).
 *
 * The egress service admits a work id into its daily ledger BEFORE relaying:
 * an admitted-but-empty answer, a relayed failure and a request aborted
 * mid-flight all spend the distinct slot. The catalog's own coordination must
 * therefore count the SPEND, not the outcome — a ledger read back from
 * `raw_anitabi.fetched_at` (the r1 design) only ever saw successful writes,
 * and a TTL pass reading it could admit a 36th distinct id the run still
 * needed. This module is the durable replacement: ONE row per UTC day in
 * `catalog_runs` (`distinct-YYYY-MM-DD`) whose `published_versions` keys are
 * the reserved ids, written by a single atomic conditional UPDATE so
 * concurrent passes, concurrent UTC-day boundaries and duplicate deliveries
 * serialize on the row instead of racing through a read-modify-write.
 *
 * The reservation is also the admission: the UPDATE's WHERE carries the
 * ceiling and, for the passes that must not starve the daily publication, the
 * day's RESERVE. A work already on the ledger always re-admits (a repeated id
 * spends nothing new); a new id is written only while
 * `count + 1 <= 35 - reserveFloor`. Denial means the work is never fetched —
 * it waits for the next UTC day, exactly as the service's own refusal would
 * park it, except no request was spent finding out.
 *
 * The reserve is what keeps the 06:00 run's publication un-starvable. A
 * `partial` or `failed` daily run is RESUMABLE on the same UTC day
 * (`run-resume.ts` re-claims either, and the admin full-ingest replays the
 * same day key), so it is NOT settled: the reserve stays at the run's
 * unspent work budget until it completes. Only a completed run releases it.
 */

import type { SqlOrmPlan } from "@prisma/orm-postgres/relational-core/types";
import type { CatalogPrisma } from "../db/prisma";
import { asJsonValue } from "../db/json";
import { mergeJsonbKey } from "../db/plans";
import { isUniqueViolation } from "../db/pg-error";
import { DAILY_WORK_CAP } from "../cron-config";

/** The egress service's distinct-work ledger size per UTC day — the hard ceiling this module coordinates under. */
export const EGRESS_DISTINCT_WORKS_PER_UTC_DAY = 35;

/** The run id of the UTC day's ledger row. */
export function distinctLedgerRunId(dateUtc: string): string {
  return "distinct-" + dateUtc;
}

/** One reservation's verdict: admitted (already counted or newly reserved) or denied by the ceiling plus reserve. */
export type ReserveOutcome = "admitted" | "denied";

/** The injected reservation closure every ingest path carries on its upstream access. */
export type ReserveDistinctWork = (bangumiId: string) => Promise<ReserveOutcome>;

/**
 * The reservation closure for one pass: the day key is the caller's clock at
 * the moment the pass opens, so every work of the pass lands on one row even
 * across a midnight boundary. A pass that needs no reserve (the daily run
 * itself, manual ingests, the launch batches) takes floor 0 — its spend is
 * still counted, it just cannot be starved out of the ledger.
 */
export function distinctReservation(
  query: CatalogPrisma,
  dayKey: string,
  reserveFloor: number,
): ReserveDistinctWork {
  return (workId) => reserveDistinctWork(query, dayKey, workId, reserveFloor);
}

/**
 * Atomically reserve `workId` on the UTC day's ledger.
 *
 * One statement, three outcomes: the row does not exist yet (this pass races
 * the day's first reservation), the id is already counted (nothing to do,
 * admitted), or the conditional UPDATE either writes the id or refuses it —
 * `count < cap - floor` evaluated against the row as the statement locks it,
 * so two concurrent passes cannot both admit the final slot. A new id whose
 * admission would overshoot the ceiling-plus-reserve is denied BEFORE the
 * egress is ever called, which is the whole point of the coordination.
 */
export async function reserveDistinctWork(
  query: CatalogPrisma,
  dayKey: string,
  workId: string,
  reserveFloor: number,
): Promise<ReserveOutcome> {
  assertFloor(reserveFloor);
  const runId = distinctLedgerRunId(dayKey);
  const first = await tryConditionalUpdate(query, runId, workId, reserveFloor);
  if (first !== null) return first;
  return insertThenUpdate(query, runId, workId, reserveFloor);
}

function assertFloor(reserveFloor: number): void {
  if (!Number.isInteger(reserveFloor) || reserveFloor < 0 || reserveFloor >= EGRESS_DISTINCT_WORKS_PER_UTC_DAY) {
    throw new Error("reserveFloor must be an integer in [0, " + String(EGRESS_DISTINCT_WORKS_PER_UTC_DAY) + ")");
  }
}

/** The conditional UPDATE; null means no ledger row exists yet. */
async function tryConditionalUpdate(
  query: CatalogPrisma,
  runId: string,
  workId: string,
  reserveFloor: number,
): Promise<ReserveOutcome | null> {
  const rows = await query.executor.query(reservationUpdate(query, runId, workId, reserveFloor));
  if (rows.length === 0) {
    return (await rowExists(query, runId)) ? "denied" : null;
  }
  return "admitted";
}

/** Create the day's ledger row with this id as its first entry, or lose the race and retry the UPDATE. */
async function insertThenUpdate(
  query: CatalogPrisma,
  runId: string,
  workId: string,
  reserveFloor: number,
): Promise<ReserveOutcome> {
  try {
    await query.executor.query(ledgerInsert(query, runId, workId));
    return "admitted";
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }
  const retried = await tryConditionalUpdate(query, runId, workId, reserveFloor);
  return retried ?? "denied";
}

/** Whether the day's ledger row exists (the UPDATE matched nothing). */
async function rowExists(query: CatalogPrisma, runId: string): Promise<boolean> {
  const rows = await query.executor.query(
    query.builder.public.catalog_runs
      .select("run_id")
      .where((fields, match) => match.eq(fields.run_id, runId))
      .limit(1)
      .build(),
  );
  return rows.length > 0;
}

/**
 * The atomic conditional claim:
 *
 *   UPDATE catalog_runs
 *   SET published_versions = published_versions || jsonb_build_object($id, 1)
 *   WHERE run_id = $run
 *     AND (published_versions ? $id
 *          OR (SELECT count(*) FROM jsonb_object_keys(published_versions)) < $remaining)
 *
 * `remaining` is `35 - reserveFloor`, bound. The two sides of the OR are what
 * make the statement the admission AND the reservation in one: an id already
 * counted re-admits unconditionally (its slot was spent when it was first
 * written), while a new one is written only inside the ceiling the floor
 * leaves. Concurrent reservers serialize on the row lock Postgres takes for
 * the update, so the count they evaluate cannot drift between check and write.
 */
function reservationUpdate(
  query: CatalogPrisma,
  runId: string,
  workId: string,
  reserveFloor: number,
): SqlOrmPlan<{ run_id: string }> {
  const remaining = EGRESS_DISTINCT_WORKS_PER_UTC_DAY - reserveFloor;
  const update = query.builder.public.catalog_runs
    .update({})
    .where((fields, match) => match.and(
      match.eq(fields.run_id, runId),
      match.or(
        match.raw`${fields.published_versions} ? ${workId}::text`.returns("pg/bool@1"),
        match.raw`(select count(*) from jsonb_object_keys(${fields.published_versions})) < ${remaining}::int`.returns("pg/bool@1"),
      ),
    ))
    .returning("run_id")
    .build();
  return mergeJsonbKey(update, "published_versions", workId);
}

/** The first reservation of a UTC day creates its ledger row already carrying the id. */
function ledgerInsert(query: CatalogPrisma, runId: string, workId: string): SqlOrmPlan {
  return query.builder.public.catalog_runs
    .insert([{
      run_id: runId,
      status: "ledger",
      published_versions: asJsonValue({ [workId]: 1 }),
    }])
    .build();
}

/** The ids the day's ledger row currently counts. */
export async function listLedgerWorkIds(
  query: CatalogPrisma,
  dayKey: string,
): Promise<ReadonlySet<string>> {
  const rows = await query.executor.query(ledgerKeysPlan(query, dayKey));
  const first = rows[0];
  if (first?.published_versions === null || first === undefined) return new Set();
  if (typeof first.published_versions !== "object" || Array.isArray(first.published_versions)) return new Set();
  return new Set(Object.keys(first.published_versions));
}

/** Read the ledger row's keys verbatim; the column is trusted internal state. */
function ledgerKeysPlan(query: CatalogPrisma, dayKey: string): SqlOrmPlan<{ published_versions: unknown }> {
  return query.builder.public.catalog_runs
    .select("published_versions")
    .where((fields, match) => match.eq(fields.run_id, distinctLedgerRunId(dayKey)))
    .build();
}

/**
 * The reserve the day's daily run still needs, in distinct-work units.
 *
 * `complete` releases everything — nothing can resume it. Every other state
 * keeps the run's UNSPENT work budget reserved: a `running` row may still be
 * in flight (or dead mid-flight and about to be reclaimed), and a `partial`
 * or `failed` one re-claims the same day key, so the works it has not spent
 * yet are still owed to it. The count is conservative — `workUsed` measures
 * attempts, and a retried work spends no new distinct slot — which is the
 * safe direction: the reserve can only ever hold back a TTL refresh, never
 * the publication it protects.
 */
export async function dailyReserveNeeded(query: CatalogPrisma, dayKey: string): Promise<number> {
  const rows = await query.executor.query(dailyReservePlan(query, dayKey));
  const row = rows[0];
  if (row === undefined || row.status === "complete") return 0;
  if (row.status === "running") return DAILY_WORK_CAP;
  return Math.max(0, DAILY_WORK_CAP - workUsedOf(row.budget_used));
}

/** The daily row's status and spend, read against the database clock's own day key. */
function dailyReservePlan(query: CatalogPrisma, dayKey: string): SqlOrmPlan<{ status: string; budget_used: unknown }> {
  return query.builder.public.catalog_runs
    .select("status", "budget_used")
    .where((fields, match) => match.eq(fields.run_id, "daily-" + dayKey))
    .build();
}

/** The work dimension of the run's recorded budget use; anything unreadable is no spend. */
function workUsedOf(budgetUsed: unknown): number {
  if (typeof budgetUsed !== "object" || budgetUsed === null) return 0;
  const used = (budgetUsed as { workUsed?: unknown }).workUsed;
  return typeof used === "number" && Number.isFinite(used) ? Math.max(0, Math.floor(used)) : 0;
}

/** The durable state TTL coordination reads once per pass. */
export interface DistinctLedgerState {
  /** Work ids the day's ledger already counts. */
  readonly distinctToday: ReadonlySet<string>;
  /** The distinct slots still owed to the day's resumable daily run. */
  readonly reserveNeeded: number;
}

/** The production ledger read for one UTC day, two round trips. */
export async function readDistinctLedgerState(query: CatalogPrisma, dayKey: string): Promise<DistinctLedgerState> {
  const [distinctToday, reserveNeeded] = await Promise.all([
    listLedgerWorkIds(query, dayKey),
    dailyReserveNeeded(query, dayKey),
  ]);
  return { distinctToday, reserveNeeded };
}

/**
 * The pure admission rule: which of the pass's candidates the batch may
 * ingest. `newAdmissions` counts the works of THIS pass already admitted as
 * new distinct ids, so a serial batch cannot overspend the remainder within
 * itself; the atomic reservation remains the authority across passes.
 *
 *   - a work the ledger already counts is always admitted: its refresh costs
 *     the ceiling nothing new;
 *   - a new id is admitted only while `count + reserve + admissions` leaves
 *     room for the next one inside the 35 — the reserve is the daily run's
 *     unspent budget, so a pre-completion refresh can never take a slot the
 *     publication still needs.
 */
export function selectTtlAdmission(
  candidates: readonly string[],
  state: DistinctLedgerState,
): readonly string[] {
  const admitted: string[] = [];
  let newAdmissions = 0;
  for (const workId of candidates) {
    if (state.distinctToday.has(workId)) {
      admitted.push(workId);
      continue;
    }
    const projected = state.distinctToday.size + state.reserveNeeded + newAdmissions + 1;
    // A full remainder closes only NEW admissions: a later candidate the day
    // already counts still costs nothing, so the scan must not stop here.
    if (projected > EGRESS_DISTINCT_WORKS_PER_UTC_DAY) continue;
    newAdmissions += 1;
    admitted.push(workId);
  }
  return admitted;
}
