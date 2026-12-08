import test from "node:test";
import assert from "node:assert/strict";
import { pool } from "./postgres.ts";
import { defaultWorker, chatHeaders, chatBody, respondCompletion } from "./default-worker.ts";

// SUT: the default host's wiring of the signed-in money gate. The reserve each
// turn holds comes from its configuration, and the gate is asked once, at admission.

const member = { TEST_IDENTITY: "member-spend-host", TEST_USER_TYPE: "user" };
const turn = { method: "POST", headers: chatHeaders, body: chatBody };

/** The rest of the members spend the whole shared budget. */
function spendTheBudget() {
  return pool.query("INSERT INTO daily_usage (usage_date, scope, cost_usd) VALUES ((now() AT TIME ZONE 'UTC')::date, 'user', 10)");
}

void test("a turn already admitted runs to its answer after others spend the budget", async (context) => {
  const { worker } = await defaultWorker(context, member, { model: async () => { await spendTheBudget(); return respondCompletion(); } });
  const response = await worker.dispatchFetch("https://host.test/v1/chat", turn);
  const wire = await response.text();
  assert.equal(response.status, 200, wire);
  assert.match(wire, /"intent":"greet_user"/);
  const rows = await pool.query("SELECT rejection_reason FROM agent_admissions");
  assert.deepEqual(rows.rows, [{ rejection_reason: null }]);
});

void test("a turn whose reserve does not fit the budget is refused before any provider traffic", async (context) => {
  const { worker, requests } = await defaultWorker(context, { ...member, AUTH_DAILY_COST_BUDGET_USD: "1", AUTH_TURN_COST_RESERVE_USD: "2" });
  const response = await worker.dispatchFetch("https://host.test/v1/chat", turn);
  const wire = await response.text();
  assert.equal(response.status, 403, wire);
  assert.match(wire, /"code":"user_budget_exhausted"/);
  assert.equal(requests.length, 0);
});

void test("an unset reserve is ten cents a turn", async (context) => {
  const tight = await defaultWorker(context, { ...member, AUTH_DAILY_COST_BUDGET_USD: "0.1" });
  const refused = await tight.worker.dispatchFetch("https://host.test/v1/chat", turn);
  assert.equal(refused.status, 403, await refused.text());
  const roomy = await tight.restart({ AUTH_DAILY_COST_BUDGET_USD: "0.11" });
  const admitted = await roomy.dispatchFetch("https://host.test/v1/chat", { ...turn, headers: { ...chatHeaders, "x-turn-id": "native-second" } });
  assert.equal(admitted.status, 200, await admitted.text());
});

for (const reserve of ["-0.1", "ten cents"]) {
  void test(`a reserve of ${reserve} refuses to start the host`, async (context) => {
    const { worker, requests } = await defaultWorker(context, { ...member, AUTH_TURN_COST_RESERVE_USD: reserve });
    const response = await worker.dispatchFetch("https://host.test/v1/chat", turn);
    assert.equal(response.status, 500, await response.text());
    assert.equal(requests.length, 0);
  });
}
