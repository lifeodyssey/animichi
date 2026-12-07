import type { Context } from "@earendil-works/pi-agent-core/harness/context";
import { lockOwnedConversation } from "../admission/session-owner.ts";
import { persistPermanentRejection } from "../admission/permanent-rejection.ts";
import type { AdmissionDatabase, AdmissionRecord, AdmissionTransaction } from "../admission/types.ts";

/** The two daily spend ceilings the mid-conversation checkpoints read: each payer's own
 * `daily_usage` scope. The `platform` scope — the platform's share of a BYOK translation
 * turn — is deliberately not one: BYOK turns are exempt from these ceilings, and counting
 * their translation cost here would trip the shared signed-in pool for unrelated users. */
export interface DailyBudgets {
  readonly anon: number;
  readonly user: number;
}

/** One payer scope's `daily_usage` spend, still under its ceiling. */
export function dailyBudgetAvailable(db: AdmissionDatabase, tx: AdmissionTransaction, scope: "anon" | "user", limit: number, now: number) {
  const day = new Date(now).toISOString().slice(0, 10);
  return tx.query(db.raw.sql`SELECT coalesce(sum(cost_usd), 0) < ${limit}::numeric AS available
    FROM daily_usage WHERE usage_date = ${day}::date AND scope = ${scope}`.returnsRow({ available: "pg/bool@1" }).build());
}

/** The mid-conversation spend verdict for a reserved admission: its own payer scope's
 * ceiling, read off the wall clock exactly like the guest checkpoint always has. */
async function budgetVerdict(db: AdmissionDatabase, tx: AdmissionTransaction, row: AdmissionRecord, budgets: DailyBudgets) {
  const scope = row.payer === "user" ? "user" : "anon";
  const limit = scope === "user" ? budgets.user : budgets.anon;
  const available = (await dailyBudgetAvailable(db, tx, scope, limit, Date.now()))[0]?.available;
  return available ? "allowed" : "quota_exhausted";
}

/** Business truth is re-read before drive/tool effects; deleted conversations are never recreated. */
export async function operationAuthority(db: AdmissionDatabase, sessionId: string, operationId: string, budgets: DailyBudgets, context: Context) {
  context.abortSignal?.throwIfAborted();
  return db.transaction(async (tx) => {
    const row = await tx.orm.public.AgentAdmission.where({ sessionId, operationId }).first();
    if (row?.state !== "accepted" || !await lockOwnedConversation(db, tx, row)) return "unavailable";
    if (row.rejectionReason !== null) return "rejected";
    if (row.payer === "byok") return "allowed";
    // A signed-in turn accepted before per-user reservations shipped carries none, and
    // the deploy window keeps it driving; a guest always reserved, so a guest without
    // one is a pre-quota row the checkpoint never admitted in the first place.
    if (row.payer === "user" && row.quotaReservedAt === null) return "allowed";
    if (row.quotaReservedAt === null || row.quotaRefundedAt !== null) return "unavailable";
    return budgetVerdict(db, tx, row, budgets);
  });
}

/** Every tool uses the model admission's existing reservation; replay never increments it again. */
export async function requireToolAuthority(db: AdmissionDatabase, sessionId: string, operationId: string, budgets: DailyBudgets, context: Context) {
  const authority = await operationAuthority(db, sessionId, operationId, budgets, context);
  if (authority === "allowed") return;
  if (authority === "quota_exhausted") await persistPermanentRejection(db, { sessionId, operationId }, authority);
  throw new Error("The operation is not authorized to execute a tool");
}
