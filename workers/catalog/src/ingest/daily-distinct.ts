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
import { insertOrIgnore, mergeJsonbKey } from "../db/plans";
import { utcDateOf } from "../operational-config";
import { DAILY_WORK_CAP } from "../cron-config";

/** The egress service's distinct-work ledger size per UTC day — the hard ceiling this module coordinates under. */
export const EGRESS_DISTINCT_WORKS_PER_UTC_DAY = 35;

/**
 * The admission denial surfaced at an egress attempt: the UTC ledger refused
 * the work, so the request must not leave — never retried, because a retry
 * inside the same UTC day cannot change the verdict, and the ceiling
 * forbids the request it would cost. Carrying no upstream shape, it is
 * neither an upstream failure nor a retryable one.
 */
export class DistinctAdmissionDeniedError extends Error {
  constructor(readonly bangumiId: string) {
    super(`the distinct-work UTC ledger denied admission for work ${bangumiId}`);
    this.name = "DistinctAdmissionDeniedError";
  }
}

/**
 * A reservation that itself failed at an egress attempt — the database was
 * unreachable, the closure threw — carrying the EXACT original error so the
 * caller can unwrap and rethrow it unclassified: a ledger outage is not an
 * upstream failure and must never be negative-cached or retried as one.
 */
export class DistinctReservationError extends Error {
  constructor(readonly cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "DistinctReservationError";
  }
}

/** The run id of the UTC day's ledger row. */
export function distinctLedgerRunId(dateUtc: string): string {
  return "distinct-" + dateUtc;
}

/** One reservation's verdict: admitted (already counted or newly reserved) or denied by the ceiling plus reserve. */
export type ReserveOutcome = "admitted" | "denied";

/** The injected reservation closure every ingest path carries on its upstream access. */
export type ReserveDistinctWork = (bangumiId: string) => Promise<ReserveOutcome>;

/**
 * How the reserve floor is known at each reservation: either a fixed value
 * (the daily run itself, manual ingests, the launch batches — counted, never
 * starved out), or a per-day resolver read against the RESOLVED UTC day of
 * that reservation. The resolver's answer is cached per day for the closure's
 * lifetime: within one UTC day the reserve can only ever shrink (the daily
 * run completes or spends budget — both make MORE room), so a pass-opening
 * read is the conservative value the coordination needs, and re-reading it
 * per work would cost a round trip to learn nothing actionable.
 */
export type ReservationFloor = number | ((dayKey: string) => Promise<number>);

/** The configuration a reservation closure binds. */
export interface DistinctReservationConfig {
  /**
   * The clock each reservation resolves its UTC day from; absent = the wall
   * clock. It is called PER RESERVATION — never captured once — because the
   * egress service's own ledger keys on its Redis `TIME` at the moment the
   * request arrives: a long-running pass that crosses UTC midnight must
   * charge the NEW day's row (and obey the new day's reserve), since those
   * are the slots the upstream calls actually spend.
   */
  readonly nowMs?: () => number;
  /** The reserve floor, fixed or resolved per UTC day; absent = 0. */
  readonly reserveFloor?: ReservationFloor;
}

/**
 * The reservation closure for one pass. Each call resolves the CURRENT UTC
 * day from the configured clock, so a pass straddling midnight charges
 * pre-midnight works to the opening day and post-midnight works to the next
 * — matching the egress service's own ledger exactly — instead of letting a
 * stale opening-day string spend the new day's real capacity uncounted.
 */
export function distinctReservation(
  query: CatalogPrisma,
  config: DistinctReservationConfig = {},
): ReserveDistinctWork {
  const nowMs = config.nowMs ?? (() => Date.now());
  const floors = new Map<string, number>();
  return async (workId) => {
    const dayKey = utcDateOf(nowMs());
    const floor = await floorForDay(query, dayKey, config.reserveFloor ?? 0, floors);
    return reserveDistinctWork(query, dayKey, workId, floor);
  };
}

/** The floor one reservation charges against: fixed values need no lookup; resolvers are cached per day. */
async function floorForDay(
  query: CatalogPrisma,
  dayKey: string,
  floor: ReservationFloor,
  cache: Map<string, number>,
): Promise<number> {
  if (typeof floor === "number") return floor;
  const cached = cache.get(dayKey);
  if (cached !== undefined) return cached;
  const resolved = await floor(dayKey);
  cache.set(dayKey, resolved);
  return resolved;
}

/**
 * Atomically reserve `workId` on the UTC day's ledger, in two steps that are
 * each atomic and together race-free:
 *
 *   1. ensure the day's ledger row EXISTS — `INSERT … ON CONFLICT DO NOTHING`
 *      carrying an empty key set, so every concurrent first-of-day reserver
 *      either creates the row or harmlessly loses to whoever did, with no
 *      error and no key written by either;
 *   2. the single conditional UPDATE — `already present OR count < cap - floor`
 *      evaluated against the row as the statement locks it, so the admission
 *      and the write are one indivisible decision and concurrent reservers
 *      cannot both take the final slot.
 *
 * There is deliberately no "row exists?" read anywhere: the r2 shape answered
 * an UPDATE's zero rows with a row-existence read, and a concurrent inserter
 * could make that read witness a freshly created row — turning "the UPDATE
 * ran before the row existed" into a false denial even at floor 0. Because
 * the row is guaranteed by step 1, zero rows now means exactly one thing: the
 * condition refused. At floor 35 the same statement still re-admits every
 * already-counted id (the key-existence half of the OR) while refusing every
 * new one — including on an empty ledger, where nothing is ever written.
 */
export async function reserveDistinctWork(
  query: CatalogPrisma,
  dayKey: string,
  workId: string,
  reserveFloor: number,
): Promise<ReserveOutcome> {
  assertFloor(reserveFloor);
  const runId = distinctLedgerRunId(dayKey);
  await query.executor.query(ledgerRowInsert(query, runId));
  const rows = await query.executor.query(reservationUpdate(query, runId, workId, reserveFloor));
  return rows.length > 0 ? "admitted" : "denied";
}

function assertFloor(reserveFloor: number): void {
  if (!Number.isInteger(reserveFloor) || reserveFloor < 0 || reserveFloor > EGRESS_DISTINCT_WORKS_PER_UTC_DAY) {
    throw new Error("reserveFloor must be an integer in [0, " + String(EGRESS_DISTINCT_WORKS_PER_UTC_DAY) + "]");
  }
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

/**
 * The day's empty ledger row, created if absent and never overwritten. It
 * carries NO key: the admission of the first id belongs to the conditional
 * UPDATE alone, so an insert that wins its race cannot smuggle a new id past
 * a floor that leaves no room — at floor 35 the ledger opens empty and stays
 * empty for every new id, exactly as the ceiling demands.
 */
function ledgerRowInsert(query: CatalogPrisma, runId: string): SqlOrmPlan {
  return insertOrIgnore(
    query.builder.public.catalog_runs
      .insert([{
        run_id: runId,
        status: "ledger",
        published_versions: asJsonValue({}),
      }])
      .build(),
  );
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
 * keeps the run's UNPUBLISHED share of the cap reserved: a `running` row may
 * still be in flight (or dead mid-flight and about to be reclaimed), and a
 * `partial` or `failed` one re-claims the same day key, so the works it has
 * not PUBLISHED yet are still owed to it. The measure is the row's
 * `published_versions` keys — the same marker `pendingWithinCap`
 * (`./run-resume`) resumes against — because it is the only count that means
 * "distinct slots this run still needs": it persists exactly across
 * multi-attempt resumes (unlike `budget_used.workUsed`, which resets per
 * attempt) and it never counts a Bangumi subject failure, which is charged
 * to `workUsed` without ever spending a distinct-work slot.
 */
export async function dailyReserveNeeded(query: CatalogPrisma, dayKey: string): Promise<number> {
  const rows = await query.executor.query(dailyReservePlan(query, dayKey));
  const row = rows[0];
  // Only `complete` releases the reserve: a row that does not exist yet —
  // every UTC day before the 06:00 discovery fires — is a run whose whole
  // budget is still owed, exactly like a `running` one. Returning 0 here was
  // the starvation hole: pre-06:00 TTL and drain passes would admit new
  // distinct ids into slots the not-yet-started daily publication needs.
  if (row?.status === "complete") return 0;
  if (row === undefined || row.status === "running") return DAILY_WORK_CAP;
  return Math.max(0, DAILY_WORK_CAP - publishedCountOf(row.published_versions));
}

/** The daily row's status and its published-work markers, read against the database clock's own day key. */
function dailyReservePlan(query: CatalogPrisma, dayKey: string): SqlOrmPlan<{ status: string; published_versions: unknown }> {
  return query.builder.public.catalog_runs
    .select("status", "published_versions")
    .where((fields, match) => match.eq(fields.run_id, "daily-" + dayKey))
    .build();
}

/** The count of works the run has published so far; anything unreadable is none. */
function publishedCountOf(publishedVersions: unknown): number {
  if (typeof publishedVersions !== "object" || publishedVersions === null) return 0;
  if (Array.isArray(publishedVersions)) return 0;
  return Object.keys(publishedVersions).length;
}
