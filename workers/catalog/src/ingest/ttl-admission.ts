/**
 * The TTL pass's admission read (`./daily-distinct` owns the ledger itself):
 * which of the pass's stale candidates may ingest, given what the day's
 * ledger already counts and what the resumable daily run is still owed.
 *
 * The read is a snapshot of ONE day — the day the pass opened. It is a
 * pre-filter only: the atomic reservation (`distinctReservation`) remains the
 * authority across passes and resolves its own UTC day per call, so a stale
 * snapshot can only ever over-filter (costing a refresh a day), never
 * overspend.
 */
import type { CatalogPrisma } from "../db/prisma";
import { dailyReserveNeeded, EGRESS_DISTINCT_WORKS_PER_UTC_DAY, listLedgerWorkIds } from "./daily-distinct";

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
