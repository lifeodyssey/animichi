import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareModelAdmission } from "../src/agent/admission/admit-model-request.ts";
import type { ModelAdmissionRequest } from "../src/agent/admission/types.ts";
import { database, pool, NOW, DAY, IDENTITY } from "./postgres.ts";

// SUT: the money gate on a signed-in, platform-paid turn. A turn's cost reaches
// daily_usage only when it settles, so every turn in flight holds a reserve:
// settled + reserve x turns in flight (the asking one included) < the budget.
// Here the budget has room for two turns.

const USER_IDENTITY = "5f2b8a4e-9f0e-4d76-8a1e-77b31d5a4f21";
const options = { anonymousAllowance: 0, userAllowance: 0, now: NOW, anonymousDailyBudget: 0.25, userSpend: { dailyBudget: 0.25, turnReserve: 0.1 } };
const inFlight = { clientMessageId: "in-flight", kind: "model", identityId: USER_IDENTITY, payer: "user", requestDigest: "in-flight-digest", state: "accepted" } as const;

async function openSession() {
  const id = crypto.randomUUID();
  await database.orm.public.PiSession.create({ id, metadata: { id, createdAt: NOW, storageVersion: 1 } });
  return id;
}

/** One turn asked for in a conversation of its own, and what the gate said: "admitted", or the reason it refused. */
async function ask(payer: Pick<ModelAdmissionRequest, "payer" | "identityId"> = { payer: "user", identityId: USER_IDENTITY }) {
  const sessionId = await openSession();
  await prepareModelAdmission(database, { ...payer, sessionId, locale: "ja", clientMessageId: "asked", text: "Plan a route" }, options);
  const { rows } = await pool.query<{ verdict: string }>("SELECT coalesce(rejection_reason, 'admitted') AS verdict FROM agent_admissions WHERE session_id = $1", [sessionId]);
  return rows[0]?.verdict;
}

function settleEverything() {
  return pool.query("UPDATE agent_admissions SET state = 'settled' WHERE state IN ('pending', 'accepted')");
}

/** Moves every turn's registration back by the database's own clock, the one the gate reads. */
function registerMinutesAgo(minutes: number) {
  return pool.query("UPDATE agent_admissions SET created_at = now() - make_interval(mins => $1)", [minutes]);
}

/** Three turns of one sort, each in a conversation of its own: more than the budget holds, if they counted. */
async function seedThree(row: object = {}) {
  for (const operationId of ["first", "second", "third"]) {
    await database.orm.public.AgentAdmission.create({ ...inFlight, sessionId: await openSession(), operationId, ...row });
  }
}

void test("turns in flight hold the budget, and settling them gives it back", async () => {
  assert.deepEqual([await ask(), await ask(), await ask()], ["admitted", "admitted", "user_budget_exhausted"]);
  await settleEverything();
  assert.equal(await ask(), "admitted");
});

void test("a settled turn holds its real cost in place of the reserve", async () => {
  assert.equal(await ask(), "admitted");
  await settleEverything();
  await pool.query("INSERT INTO daily_usage (usage_date, scope, cost_usd) VALUES ($1, 'user', 0.16)", [DAY]);
  assert.equal(await ask(), "user_budget_exhausted");
});

void test("eight conversations asking at once never get more turns than the budget holds", async () => {
  const verdicts = await Promise.all(Array.from({ length: 8 }, () => ask()));
  const admitted = verdicts.filter((verdict) => verdict === "admitted").length;
  assert.ok(admitted <= 2, `${String(admitted)} of 8 turns were admitted`);
});

void test("a turn registered nine minutes ago still holds its reserve", async () => {
  await seedThree();
  await registerMinutesAgo(9);
  assert.equal(await ask(), "user_budget_exhausted");
});

void test("turns registered over ten minutes ago hold none of the budget", async () => {
  await seedThree();
  await registerMinutesAgo(11);
  assert.deepEqual([await ask(), await ask(), await ask()], ["admitted", "admitted", "user_budget_exhausted"]);
});

for (const [sort, row] of [
  ["paid with the member's own key", { payer: "byok" }],
  ["of guests", { payer: "anon", identityId: IDENTITY }],
  ["that only place a selection", { kind: "selection", operationId: null, selectionRequest: { of: "points", pointIds: [], origin: null, locale: "ja" } }],
  ["already settled", { state: "settled" }],
  ["refused", { state: "void" }],
] as const) {
  void test(`turns ${sort} hold none of the budget`, async () => {
    await seedThree(row);
    assert.deepEqual([await ask(), await ask(), await ask()], ["admitted", "admitted", "user_budget_exhausted"]);
  });
}

void test("a guest's budget holds no reserve for turns in flight", async () => {
  await seedThree({ payer: "anon", identityId: IDENTITY });
  assert.equal(await ask({ payer: "anon", identityId: IDENTITY }), "admitted");
});
