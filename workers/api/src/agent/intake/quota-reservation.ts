/** Pure daily-quota eligibility and the original UTC reservation day. */

/** The exact counter row one turn reserves a message in. */
export interface QuotaReservation {
  readonly identityId: string;
  /** The counter's `usage_date`, an ISO `YYYY-MM-DD` UTC day. */
  readonly usageDate: string;
}

/** The edge's anonymous identity shape (`src/identity/anonymous-id.ts`). */
const METERED_ANON_IDENTITY = /^anon_[0-9a-f]{32}$/;

/** The UTC calendar day every daily counter and `daily_usage` share. */
export function utcUsageDate(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/**
 * The reservation a submission takes, or `null` when nothing is metered. The
 * payer names the counter: an anonymous visitor is metered per identity in
 * `anon_daily_message_count` (subject to the edge's `anon_…` shape), a
 * signed-in visitor per user in `user_daily_message_count` (the identity is
 * the verified JWT `sub`, so no second shape gate exists to mistype), and a
 * BYOK turn spends the visitor's own key — both ceilings pass it through.
 * The payer arrives off the admission row (`String`), not the request union —
 * the values are identical, and the row is what re-reads after a crash.
 */
export function quotaReservationFor(
  payer: string,
  identityId: string,
  nowMs: number,
): QuotaReservation | null {
  if (payer === "user") return { identityId, usageDate: utcUsageDate(nowMs) };
  if (payer !== "anon" || !METERED_ANON_IDENTITY.test(identityId)) return null;
  return { identityId, usageDate: utcUsageDate(nowMs) };
}
