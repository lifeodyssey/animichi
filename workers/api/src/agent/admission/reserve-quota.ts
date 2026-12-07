import { dailyBudgetAvailable } from "../host/native-authority.ts";
import { quotaReservationFor } from "../intake/quota-reservation.ts";
import { lockOwnedConversation } from "./session-owner.ts";
import type { AdmissionDatabase, AdmissionOptions, AdmissionRecord, AdmissionTransaction } from "./types.ts";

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

/** The payer-scoped half of a per-payer option pair (the user's value, or the anonymous one). */
function scoped<T>(meters: PayerMeters, user: T, anon: T): T {
  return meters.scope === "user" ? user : anon;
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

async function budgetRemains(db: AdmissionDatabase, tx: AdmissionTransaction, meters: PayerMeters, limit: number | undefined, now: number, admissionId: string) {
  if (limit === undefined) return true;
  const available = (await dailyBudgetAvailable(db, tx, meters.scope, limit, now))[0]?.available;
  if (available) return true;
  await tx.orm.public.AgentAdmission.where({ id: admissionId }).update({ state: "void", rejectionReason: meters.budgetExhausted });
  return false;
}

async function reserveSlot(db: AdmissionDatabase, tx: AdmissionTransaction, meters: PayerMeters, quota: { usageDate: string }, identityId: string, allowance: number) {
  const reserved = meters.scope === "user"
    ? await reserveUserCounter(db, tx, identityId, quota.usageDate, allowance)
    : await reserveAnonCounter(db, tx, identityId, quota.usageDate, allowance);
  return reserved ? { quotaUsageDate: quota.usageDate } : { state: "void" as const, rejectionReason: meters.quotaExhausted };
}

async function reserve(tx: AdmissionTransaction, db: AdmissionDatabase, row: AdmissionRecord, options: AdmissionOptions) {
  const meters = metersFor(row.payer);
  const quota = quotaReservationFor(row.payer, row.identityId, options.now);
  if (meters === undefined || quota === null || row.quotaReservedAt !== null) return true;
  if (!await budgetRemains(db, tx, meters, scoped(meters, options.userDailyBudget, options.anonymousDailyBudget), options.now, row.id)) return false;
  const allowance = scoped(meters, options.userAllowance, options.anonymousAllowance);
  const update = await reserveSlot(db, tx, meters, quota, quota.identityId, allowance);
  await tx.orm.public.AgentAdmission.where({ id: row.id }).update(
    "quotaUsageDate" in update
      ? { ...update, quotaReservedAt: new Date(options.now).toISOString() }
      : update,
  );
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
