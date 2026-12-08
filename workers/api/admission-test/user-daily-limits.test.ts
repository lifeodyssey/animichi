import assert from "node:assert/strict";
import { test } from "node:test";
import { admitModelRequest } from "../src/agent/admission/admit-model-request.ts";
import { voidUnacceptedAdmission } from "../src/agent/admission/void-unaccepted.ts";
import { database, pool, SESSION_ID, NOW, DAY } from "./postgres.ts";
import { nativeHarness, context } from "./harness.ts";

// The signed-in half of the daily limits: one user's message allowance, the
// cost budget every free logged-in turn shares, and the BYOK exemption from
// both. The fixtures mirror the anonymous pair's shapes — user_daily_message_count
// for the counter, daily_usage scope='user' for the money — and the assertions
// keep the two gates from being confused with the anonymous ones.

const USER_IDENTITY = "5f2b8a4e-9f0e-4d76-8a1e-77b31d5a4f21";
const options = { anonymousAllowance: 20, userAllowance: 2, now: NOW, anonymousDailyBudget: 5, userSpend: { dailyBudget: 10, turnReserve: 0.1 } };
const userRequest = { sessionId: SESSION_ID, identityId: USER_IDENTITY, payer: "user", locale: "ja", clientMessageId: "user-first", text: "Plan a route" } as const;
const byokRequest = { ...userRequest, clientMessageId: "byok-first", payer: "byok" } as const;

async function userQuotaCount() {
  const rows = await pool.query<{ message_count: string }>("SELECT message_count::text FROM user_daily_message_count WHERE usage_date = $1 AND user_id = $2", [DAY, USER_IDENTITY]);
  return Number(rows.rows[0]?.message_count ?? 0);
}

async function spentUserQuota() {
  await pool.query("INSERT INTO user_daily_message_count (usage_date, user_id, message_count) VALUES ($1, $2, 2)", [DAY, USER_IDENTITY]);
}

async function spentUserBudget() {
  await pool.query("INSERT INTO daily_usage (usage_date, scope, cost_usd) VALUES ($1, 'user', 10)", [DAY]);
}

function rejectedReason(outcome: Awaited<ReturnType<typeof admitModelRequest>>) {
  if (outcome.kind !== "rejected") assert.fail(`expected a rejection, got ${outcome.kind}`);
  return outcome.reason;
}

void test("a user past the daily message cap is refused without spending a slot", async () => {
  const native = await nativeHarness();
  try {
    await spentUserQuota();
    const refused = await admitModelRequest(database, native.lane, context, userRequest, options);
    assert.equal(rejectedReason(refused), "user_quota_exhausted");
    assert.equal(await userQuotaCount(), 2);
  } finally { await native.close(); }
});

void test("the shared signed-in cost budget refuses a new platform-paid conversation", async () => {
  const native = await nativeHarness();
  try {
    await spentUserBudget();
    const refused = await admitModelRequest(database, native.lane, context, userRequest, options);
    assert.equal(rejectedReason(refused), "user_budget_exhausted");
    assert.equal(await userQuotaCount(), 0, "a budget refusal must not consume a message slot");
  } finally { await native.close(); }
});

void test("a user under both gates reserves exactly one slot per request", async () => {
  const native = await nativeHarness();
  try {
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
    await spentUserQuota();
    await spentUserBudget();
    const refused = await admitModelRequest(database, native.lane, context, userRequest, options);
    assert.equal(rejectedReason(refused), "user_budget_exhausted");
    const exempt = await admitModelRequest(database, native.lane, context, byokRequest, options);
    assert.equal(exempt.kind, "accepted");
    assert.equal(await userQuotaCount(), 2, "a BYOK turn must not touch the user counter");
  } finally { await native.close(); }
});

void test("a voided signed-in admission refunds its reserved slot and the conversation stays usable", async () => {
  const native = await nativeHarness();
  try {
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
