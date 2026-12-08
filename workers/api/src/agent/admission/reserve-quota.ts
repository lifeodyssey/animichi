import { anonymousBudgetAvailable } from "../host/native-authority.ts";
import { quotaReservationFor, type QuotaReservation } from "../intake/quota-reservation.ts";
import { lockOwnedConversation } from "./session-owner.ts";
import type { AdmissionDatabase, AdmissionOptions, AdmissionRecord, AdmissionTransaction } from "./types.ts";
import { userSpendRemains } from "./user-spend.ts";

/** One payer's meter pair: the `daily_usage` scope its budget reads, and the two
 * `rejection_reason` values its gates refuse with. BYOK has no pair — a BYOK turn
 * spends the visitor's own key, so both ceilings pass it through untouched. */
interface PayerMeters {
  readonly scope: "anon" | "user";
  readonly budgetExhausted: string;
  readonly quotaExhausted: string;
}

const ANON_METERS: PayerMeters = {
  scope: "anon",
  budgetExhausted: "anonymous_budget_exhausted",
  quotaExhausted: "anonymous_quota_exhausted",
};

const USER_METERS: PayerMeters = {
  scope: "user",
  budgetExhausted: "user_budget_exhausted",
  quotaExhausted: "user_quota_exhausted",
};

/** BYOK has no meter pair (undefined) — its turns pass both ceilings through. An unknown
 * payer is a row the tiers never write, so it refuses loudly instead of metering nothing. */
function metersFor(payer: string): PayerMeters | undefined {
  if (payer === "user") return USER_METERS;
  if (payer === "anon") return ANON_METERS;
  if (payer === "byok") return undefined;
  throw new Error("Invalid admission payer");
}

async function reserveAnonCounter(db: AdmissionDatabase, tx: AdmissionTransaction, identityId: string, day: string, allowance: number) {
  const plan = db.raw.sql`INSERT INTO anon_daily_message_count (usage_date, anon_id, message_count)
    VALUES (${day}::date, ${identityId}, 1) ON CONFLICT (usage_date, anon_id) DO UPDATE
    SET message_count = anon_daily_message_count.message_count + 1
    WHERE ${allowance} = 0 OR anon_daily_message_count.message_count < ${allowance}
    RETURNING message_count::integer AS count`.returnsRow({ count: "pg/int4@1" }).build();
  return (await tx.query(plan)).length === 1;
}

async function reserveUserCounter(db: AdmissionDatabase, tx: AdmissionTransaction, identityId: string, day: string, allowance: number) {
  const plan = db.raw.sql`INSERT INTO user_daily_message_count (usage_date, user_id, message_count)
    VALUES (${day}::date, ${identityId}, 1) ON CONFLICT (usage_date, user_id) DO UPDATE
    SET message_count = user_daily_message_count.message_count + 1
    WHERE ${allowance} = 0 OR user_daily_message_count.message_count < ${allowance}
    RETURNING message_count::integer AS count`.returnsRow({ count: "pg/int4@1" }).build();
  return (await tx.query(plan)).length === 1;
}

async function budgetRemains(db: AdmissionDatabase, tx: AdmissionTransaction, meters: PayerMeters, options: AdmissionOptions) {
  if (meters.scope === "user") return options.userSpend === undefined || userSpendRemains(db, tx, options.userSpend, options.now);
  if (options.anonymousDailyBudget === undefined) return true;
  return (await anonymousBudgetAvailable(db, tx, options.anonymousDailyBudget, options.now))[0]?.available === true;
}

async function reserveSlot(db: AdmissionDatabase, tx: AdmissionTransaction, meters: PayerMeters, quota: QuotaReservation, options: AdmissionOptions) {
  const reserved = meters.scope === "user"
    ? await reserveUserCounter(db, tx, quota.identityId, quota.usageDate, options.userAllowance)
    : await reserveAnonCounter(db, tx, quota.identityId, quota.usageDate, options.anonymousAllowance);
  return reserved
    ? { quotaUsageDate: quota.usageDate, quotaReservedAt: new Date(options.now).toISOString() }
    : { state: "void" as const, rejectionReason: meters.quotaExhausted };
}

async function reserve(tx: AdmissionTransaction, db: AdmissionDatabase, row: AdmissionRecord, options: AdmissionOptions) {
  const meters = metersFor(row.payer);
  const quota = quotaReservationFor(row.payer, row.identityId, options.now);
  if (meters === undefined || quota === null || row.quotaReservedAt !== null) return true;
  const update = await budgetRemains(db, tx, meters, options)
    ? await reserveSlot(db, tx, meters, quota, options)
    : { state: "void" as const, rejectionReason: meters.budgetExhausted };
  await tx.orm.public.AgentAdmission.where({ id: row.id }).update(update);
  return "quotaUsageDate" in update;
}

export function reserveAdmissionQuota(db: AdmissionDatabase, admission: AdmissionRecord, options: AdmissionOptions) {
  return db.transaction(async (tx) => {
    if (!await lockOwnedConversation(db, tx, admission)) throw new Error("Conversation ownership changed");
    const row = await tx.orm.public.AgentAdmission.where({ id: admission.id }).first();
    if (row?.state !== "pending") return false;
    return reserve(tx, db, row, options);
  });
}
