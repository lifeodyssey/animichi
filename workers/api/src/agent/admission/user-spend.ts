import { utcUsageDate } from "../intake/quota-reservation.ts";
import type { AdmissionDatabase, AdmissionTransaction } from "./types.ts";

/** What the signed-in, platform-paid turns may spend together in a UTC day. */
export interface UserSpend {
  readonly dailyBudget: number;
  /** What a turn counts for until it settles, in USD. */
  readonly turnReserve: number;
}

/** A turn unsettled for longer is taken for stuck, and stops holding its reserve. */
const IN_FLIGHT_MINUTES = 10;

/**
 * Whether the asking turn fits today's budget: what has settled, plus a reserve for every turn
 * in flight. The asking turn's own pending row is committed before this runs
 * (`persistRequestIntent`), so it is counted, and no two turns can miss each other. One
 * statement reads both halves, so a turn that settles meanwhile counts once.
 *
 * The `platform` scope is left out because no turn spends it: it is the platform's share of a
 * BYOK turn, and a BYOK turn translates with the member's own key too (`operationToolsContext`).
 */
export async function userSpendRemains(db: AdmissionDatabase, tx: AdmissionTransaction, spend: UserSpend, now: number) {
  const rows = await tx.query(db.raw.sql`SELECT
    (SELECT coalesce(sum(cost_usd), 0) FROM daily_usage WHERE usage_date = ${utcUsageDate(now)}::date AND scope = 'user')
    + ${spend.turnReserve}::numeric * (SELECT count(*) FROM agent_admissions
      WHERE payer = 'user' AND kind = 'model' AND state IN ('pending', 'accepted')
      AND created_at > now() - make_interval(mins => ${IN_FLIGHT_MINUTES}::integer))
    < ${spend.dailyBudget}::numeric AS available`.returnsRow({ available: "pg/bool@1" }).build());
  return rows[0]?.available === true;
}
