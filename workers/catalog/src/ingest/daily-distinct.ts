/**
 * The distinct-work UTC-day ledger coordinating the normal-mode TTL refresh
 * with the 06:00 daily run (#1792's shared 35-distinct-works ceiling).
 *
 * The egress service admits at most {@link EGRESS_DISTINCT_WORKS_PER_UTC_DAY}
 * DISTINCT work ids per UTC day, shared by every caller of every environment.
 * The catalog's two normal-mode ingest passes spend that ledger independently:
 * the hourly TTL refresh (`:17`) and the daily run (`06:00`). Nothing in one
 * pass knows what the other spent unless they coordinate through the data
 * plane, and the piece that hurts is asymmetric: a TTL refresh that consumes a
 * distinct slot BEFORE 06:00 can starve the daily snapshot publication, while
 * a work TTL already refreshed in the day costs the daily run nothing at all —
 * re-ingesting it is a repeated id, which the ledger does not count again.
 *
 * The ledger the catalog reads is `raw_anitabi.fetched_at`: the egress cost of
 * a work is its points/detail fetch, and the raw row's fetch stamp is the one
 * record both ingest paths (the TTL pass's `IngestBangumi` and the daily run's
 * `ingestRunWork`) write on success. It is a SOFT floor — an egress-refused
 * work spent its distinct slot without ever writing raw — and the service's
 * own ledger is the hard ceiling either way; the coordination here exists to
 * keep the scheduler from spending the day into the refusal in the first place.
 *
 * The rule (pure, in {@link selectTtlAdmission}):
 *
 *   - a stale work ALREADY in today's distinct set is always admitted: its
 *     refresh costs the ledger nothing new;
 *   - while the daily run has not settled (no terminal row for today — the
 *     run is still ahead of us, or in flight), TTL admits NO new distinct work:
 *     the day may need every one of the 35 slots, and the daily publication
 *     outranks the refresh;
 *   - once the day's run row is terminal (complete, partial or failed), TTL
 *     may spend what is left: a new distinct work is admitted only while
 *     `distinctToday + newAdmissions` stays within the ceiling.
 */
import type { SqlOrmPlan } from "@prisma/orm-postgres/relational-core/types";
import type { CatalogPrisma } from "../db/prisma";

/** The egress service's distinct-work ledger size per UTC day — the hard ceiling this module coordinates under. */
export const EGRESS_DISTINCT_WORKS_PER_UTC_DAY = 35;

/** The works whose raw anitabi payload was fetched inside the current UTC day. */
export async function listTodayDistinctWorkIds(query: CatalogPrisma): Promise<ReadonlySet<string>> {
  const rows = await query.executor.query(todayDistinctPlan(query));
  return new Set(rows.map((row) => row.work_id));
}

/**
 * The distinct set is read against the DATABASE's clock, truncated in UTC: the
 * egress ledger is keyed by UTC day, so the floor must truncate in the same
 * zone regardless of the session's timezone setting.
 */
function todayDistinctPlan(query: CatalogPrisma): SqlOrmPlan<{ work_id: string }> {
  return query.builder.public.raw_anitabi
    .select("work_id")
    .where((_fields, fns) => fns.raw`fetched_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`.returns("pg/bool@1"))
    .build();
}

/** Whether the daily run for the current UTC day has reached a terminal status. */
export async function dailyRunSettledToday(query: CatalogPrisma): Promise<boolean> {
  const rows = await query.executor.query(dailySettledPlan(query));
  return rows.length > 0;
}

/**
 * A terminal daily row releases the reserve: complete, partial or failed all
 * mean the day is no longer counting on the slots the reserve protects.
 */
function dailySettledPlan(query: CatalogPrisma): SqlOrmPlan<{ run_id: string }> {
  return query.builder.public.catalog_runs
    .select("run_id")
    .where((fields, fns) => fns.and(
      fns.raw`${fields.run_id} = 'daily-' || to_char(now() at time zone 'utc', 'YYYY-MM-DD')`.returns("pg/bool@1"),
      fns.raw`${fields.status} in ('complete', 'partial', 'failed')`.returns("pg/bool@1"),
    ))
    .limit(1)
    .build();
}

/** The durable state TTL coordination reads once per pass. */
export interface DistinctLedgerState {
  /** Work ids whose anitabi fetch already landed inside this UTC day. */
  readonly distinctToday: ReadonlySet<string>;
  /** True once today's daily run row is terminal — the reserve is released. */
  readonly dailyRunSettled: boolean;
}

/** The production ledger read: the distinct set and the daily row's settlement, one round trip each. */
export async function readDistinctLedgerState(query: CatalogPrisma): Promise<DistinctLedgerState> {
  const [distinctToday, dailyRunSettled] = await Promise.all([
    listTodayDistinctWorkIds(query),
    dailyRunSettledToday(query),
  ]);
  return { distinctToday, dailyRunSettled };
}

/**
 * The pure admission rule: which of the pass's stale candidates the TTL batch
 * may ingest. `newAdmissions` counts the works of THIS pass already admitted
 * as new distinct ids, so a single batch cannot overspend the remainder by
 * parallelism-within-the-pass (the batch is serial; the count is exact).
 *
 * While the reserve holds (the daily run has not settled), a work that is not
 * already in today's distinct set is skipped, however fresh its slot in the
 * batch would be: every new distinct id TTL spends before the run completes
 * is one the 06:00 publication cannot spend. Once settled, the remainder is
 * spent in batch order — the list is already stalest-first.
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
    if (!state.dailyRunSettled) continue;
    const projected = state.distinctToday.size + newAdmissions + 1;
    // A spent day closes only NEW admissions: a later candidate the day
    // already counts still costs nothing, so the scan must not stop here.
    if (projected > EGRESS_DISTINCT_WORKS_PER_UTC_DAY) continue;
    newAdmissions += 1;
    admitted.push(workId);
  }
  return admitted;
}
