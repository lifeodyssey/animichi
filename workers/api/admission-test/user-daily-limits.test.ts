import assert from "node:assert/strict";
import { test } from "node:test";
import { admitModelRequest } from "../src/agent/admission/admit-model-request.ts";
import { voidUnacceptedAdmission } from "../src/agent/admission/void-unaccepted.ts";
import { operationAuthority } from "../src/agent/host/native-authority.ts";
import { database, pool, SESSION_ID, NOW, DAY } from "./postgres.ts";
import { nativeHarness, context } from "./harness.ts";

// The signed-in half of the daily limits: one user's message allowance, the
// cost budget every free logged-in turn shares, and the BYOK exemption from
// both. The fixtures mirror the anonymous pair's shapes — user_daily_message_count
// for the counter, daily_usage scope='user' for the money — and the assertions
// keep the two gates from being confused with the anonymous ones.

const USER_IDENTITY = "5f2b8a4e-9f0e-4d76-8a1e-77b31d5a4f21";
const options = { anonymousAllowance: 20, userAllowance: 2, now: NOW, anonymousDailyBudget: 5, userDailyBudget: 10 };
const userRequest = { sessionId: SESSION_ID, identityId: USER_IDENTITY, payer: "user", locale: "ja", clientMessageId: "user-first", text: "Plan a route" } as const;
const byokRequest = { ...userRequest, clientMessageId: "byok-first", payer: "byok" } as const;
const budgets = { anon: 5, user: 10 } as const;

async function userQuotaCount() {
  const rows = await pool.query<{ message_count: string }>("SELECT message_count::text FROM user_daily_message_count WHERE usage_date = $1 AND user_id = $2", [DAY, USER_IDENTITY]);
  return Number(rows.rows[0]?.message_count ?? 0);
}

async function cleanUserMeters() {
  await pool.query("DELETE FROM user_daily_message_count");
  await pool.query("DELETE FROM daily_usage WHERE scope = 'user'");
}

async function spentUserQuota() {
  await pool.query("INSERT INTO user_daily_message_count (usage_date, user_id, message_count) VALUES ($1, $2, 2)", [DAY, USER_IDENTITY]);
}

async function spentUserBudget(usageDate = DAY) {
  await pool.query("INSERT INTO daily_usage (usage_date, scope, cost_usd) VALUES ($1, 'user', 10)", [usageDate]);
}

function rejectedReason(outcome: Awaited<ReturnType<typeof admitModelRequest>>) {
  if (outcome.kind !== "rejected") assert.fail(`expected a rejection, got ${outcome.kind}`);
  return outcome.reason;
}

void test("a user past the daily message cap is refused without spending a slot", async () => {
  const native = await nativeHarness();
  try {
    await cleanUserMeters();
    await spentUserQuota();
    const refused = await admitModelRequest(database, native.lane, context, userRequest, options);
    assert.equal(rejectedReason(refused), "user_quota_exhausted");
    assert.equal(await userQuotaCount(), 2);
  } finally { await native.close(); }
});

void test("the shared signed-in cost budget refuses a new platform-paid conversation", async () => {
  const native = await nativeHarness();
  try {
    await cleanUserMeters();
    await spentUserBudget();
    const refused = await admitModelRequest(database, native.lane, context, userRequest, options);
    assert.equal(rejectedReason(refused), "user_budget_exhausted");
    assert.equal(await userQuotaCount(), 0, "a budget refusal must not consume a message slot");
  } finally { await native.close(); }
});

void test("a user under both gates reserves exactly one slot per request", async () => {
  const native = await nativeHarness();
  try {
    await cleanUserMeters();
    const accepted = await admitModelRequest(database, native.lane, context, userRequest, options);
    assert.equal(accepted.kind, "accepted");
    assert.equal(await userQuotaCount(), 1);
    const replay = await admitModelRequest(database, native.lane, context, userRequest, options);
    assert.equal(replay.kind, "replayed");
    assert.equal(await userQuotaCount(), 1, "a replay must not reserve a second slot");
  } finally { await native.close(); }
});

void test("BYOK turns skip both signed-in gates the same fixture refuses", async () => {
  const native = await nativeHarness();
  try {
    await cleanUserMeters();
    await spentUserQuota();
    await spentUserBudget();
    const refused = await admitModelRequest(database, native.lane, context, userRequest, options);
    assert.equal(rejectedReason(refused), "user_budget_exhausted");
    const exempt = await admitModelRequest(database, native.lane, context, byokRequest, options);
    assert.equal(exempt.kind, "accepted");
    assert.equal(await userQuotaCount(), 2, "a BYOK turn must not touch the user counter");
  } finally { await native.close(); }
});

void test("the shared signed-in cost budget also gates tools mid-conversation", async () => {
  const byokSession = "01992000-0000-7000-8000-000000000048";
  const native = await nativeHarness();
  try {
    await cleanUserMeters();
    const accepted = await admitModelRequest(database, native.lane, context, userRequest, options);
    if (accepted.kind !== "accepted") assert.fail(`expected acceptance, got ${accepted.kind}`);
    assert.equal(await operationAuthority(database, SESSION_ID, accepted.operationId, budgets, context), "allowed");
    // operationAuthority reads the wall clock — guest parity — so the spent row must sit on
    // today's real usage date; reserve()-side checks honor the fixed options.now instead.
    await spentUserBudget(new Date().toISOString().slice(0, 10));
    assert.equal(await operationAuthority(database, SESSION_ID, accepted.operationId, budgets, context), "quota_exhausted");
    await pool.query("DELETE FROM sessions WHERE id = $1", [byokSession]);
    await database.orm.public.PiSession.create({ id: byokSession, metadata: { id: byokSession, createdAt: NOW, storageVersion: 1 } });
    await pool.query("INSERT INTO sessions (id, user_id) VALUES ($1, $2)", [byokSession, USER_IDENTITY]);
    await database.orm.public.AgentAdmission.create({ sessionId: byokSession, clientMessageId: "byok-mid", kind: "model", operationId: "byok-mid", identityId: USER_IDENTITY, payer: "byok", requestDigest: "byok-mid-digest", state: "accepted" });
    assert.equal(await operationAuthority(database, byokSession, "byok-mid", budgets, context), "allowed", "a BYOK turn must not read the shared signed-in budget");
  } finally { await native.close(); }
});

void test("a voided signed-in admission refunds its reserved slot and the conversation stays usable", async () => {
  const native = await nativeHarness();
  try {
    await cleanUserMeters();
    await pool.query("INSERT INTO sessions (id, user_id) VALUES ($1, $2)", [SESSION_ID, USER_IDENTITY]);
    await database.orm.public.AgentAdmission.create({ sessionId: SESSION_ID, clientMessageId: "user-voided", kind: "model", operationId: "user-voided", identityId: USER_IDENTITY, payer: "user", requestDigest: "void-digest", state: "pending", quotaUsageDate: DAY, quotaReservedAt: "2026-09-10T11:59:00Z" });
    await pool.query("INSERT INTO user_daily_message_count (usage_date, user_id, message_count) VALUES ($1, $2, 1)", [DAY, USER_IDENTITY]);
    const row = await database.orm.public.AgentAdmission.where({ operationId: "user-voided" }).first();
    assert.ok(row);
    assert.equal(await voidUnacceptedAdmission(database, row, NOW), true);
    assert.equal(await userQuotaCount(), 0);
    const refunded = await database.orm.public.AgentAdmission.where({ operationId: "user-voided" }).first();
    assert.ok(refunded);
    assert.equal(refunded.state, "void");
    assert.ok(refunded.quotaRefundedAt);
    const next = await admitModelRequest(database, native.lane, context, { ...userRequest, clientMessageId: "user-after-void" }, options);
    assert.equal(next.kind, "accepted", "the conversation must still accept turns after a void refund");
    assert.equal(await userQuotaCount(), 1);
  } finally { await native.close(); }
});

void test("a signed-in turn from before per-user reservations still drives, while a guest's unreserved turn does not", async () => {
  const otherSession = "01992000-0000-7000-8000-000000000047";
  const guestIdentity = "anon_00000000000000000000000000000046";
  await pool.query("INSERT INTO sessions (id, user_id) VALUES ($1, $2)", [SESSION_ID, USER_IDENTITY]);
  await database.orm.public.AgentAdmission.create({ sessionId: SESSION_ID, clientMessageId: "user-deploy-window", kind: "model", operationId: "user-deploy-window", identityId: USER_IDENTITY, payer: "user", requestDigest: "deploy-window-digest", state: "accepted" });
  await pool.query("DELETE FROM sessions WHERE id = $1", [otherSession]);
  await database.orm.public.PiSession.create({ id: otherSession, metadata: { id: otherSession, createdAt: NOW, storageVersion: 1 } });
  await pool.query("INSERT INTO sessions (id, user_id) VALUES ($1, $2)", [otherSession, guestIdentity]);
  await database.orm.public.AgentAdmission.create({ sessionId: otherSession, clientMessageId: "anon-deploy-window", kind: "model", operationId: "anon-deploy-window", identityId: guestIdentity, payer: "anon", requestDigest: "deploy-window-digest", state: "accepted" });
  assert.equal(await operationAuthority(database, SESSION_ID, "user-deploy-window", budgets, context), "allowed");
  assert.equal(await operationAuthority(database, otherSession, "anon-deploy-window", budgets, context), "unavailable");
});
