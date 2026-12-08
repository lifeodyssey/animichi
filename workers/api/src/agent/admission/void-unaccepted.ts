import { lockOwnedConversation } from "./session-owner.ts";
import type { AdmissionDatabase, AdmissionRecord, AdmissionTransaction } from "./types.ts";

async function refundReservation(db: AdmissionDatabase, tx: AdmissionTransaction, row: AdmissionRecord) {
  if (row.quotaReservedAt === null || row.quotaRefundedAt !== null) return false;
  if (row.quotaUsageDate === null) throw new Error("A reservation requires its original usage date");
  // The payer names the counter row it reserved, so a signed-in refund returns the
  // signed-in slot — looking in the anonymous table would miss the row and strand
  // the conversation on the throw below.
  const refunded = row.payer === "user"
    ? await refundUserCounter(db, tx, row.identityId, row.quotaUsageDate)
    : await refundAnonCounter(db, tx, row.identityId, row.quotaUsageDate);
  if (!refunded) throw new Error("The pending admission reservation cannot be refunded");
  return true;
}

async function refundAnonCounter(db: AdmissionDatabase, tx: AdmissionTransaction, identityId: string, usageDate: string) {
  const plan = db.raw.sql`UPDATE anon_daily_message_count SET message_count = message_count - 1
    WHERE usage_date = ${usageDate}::date AND anon_id = ${identityId} AND message_count > 0
    RETURNING message_count::integer AS count`.returnsRow({ count: "pg/int4@1" }).build();
  return (await tx.query(plan)).length === 1;
}

async function refundUserCounter(db: AdmissionDatabase, tx: AdmissionTransaction, identityId: string, usageDate: string) {
  const plan = db.raw.sql`UPDATE user_daily_message_count SET message_count = message_count - 1
    WHERE usage_date = ${usageDate}::date AND user_id = ${identityId} AND message_count > 0
    RETURNING message_count::integer AS count`.returnsRow({ count: "pg/int4@1" }).build();
  return (await tx.query(plan)).length === 1;
}

/** Only the successful, current SDK absence witnesses may enter this transaction. */
export function voidUnacceptedAdmission(db: AdmissionDatabase, admission: AdmissionRecord, now: number) {
  return db.transaction(async (tx) => {
    if (!await lockOwnedConversation(db, tx, admission)) throw new Error("Conversation ownership changed");
    const row = await tx.orm.public.AgentAdmission.where({ id: admission.id }).first();
    if (row?.state !== "pending") return false;
    const refunded = await refundReservation(db, tx, row);
    await tx.orm.public.AgentAdmission.where({ id: row.id }).update({ state: "void",
      ...(refunded ? { quotaRefundedAt: new Date(now).toISOString() } : {}) });
    return true;
  });
}
