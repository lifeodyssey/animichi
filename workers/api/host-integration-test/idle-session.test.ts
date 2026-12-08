/**
 * SUT: when `SessionAgent` stops waking itself (`src/agent/host/session-agent.ts`, `wakeSession`). A session with
 * nothing left to recover holds no schedule and no alarm, because each one bills an object and several database reads
 * every 30 seconds for good. The costlier mistake is the opposite one: a session that stops with work left never
 * finishes that chat. The turns run through the real host, the SDK's scheduler and PostgreSQL.
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { pool, IDENTITY, SESSION } from "./postgres.ts";
import { businessWorker, submission } from "./worker.ts";
import { nextNotification } from "./notification.ts";
import { armedWakes, entry, NOTHING_ARMED, post, SCAN_ARMED, settleTurn, stoppedSession, wake } from "./idle-session.ts";

const second = { ...submission, clientMessageId: "second", text: "A later message" };

/** Accept the next message natively but lose its reply, before any wake of its own is armed. */
async function loseAcceptReply(context: TestContext) {
  const restore = () => pool.query("ALTER TABLE agent_open_operations DROP CONSTRAINT IF EXISTS host_test_lost_reply");
  await pool.query("ALTER TABLE agent_open_operations ADD CONSTRAINT host_test_lost_reply CHECK (false)");
  context.after(restore);
  return restore;
}

async function assertSettled(clientMessageId: string) {
  const { rows } = await pool.query("SELECT a.state, s.settled_at IS NOT NULL AS settled FROM agent_admissions a JOIN agent_settlements s USING (operation_id) WHERE client_message_id = $1", [clientMessageId]);
  assert.deepEqual(rows, [{ state: "settled", settled: true }]);
}

void test("a session whose turn is settled holds no schedule and no alarm after one more wake", async (context) => {
  const { worker } = await businessWorker(context, {}, entry);
  await settleTurn(context, worker);
  await wake(worker);
  assert.deepEqual(await armedWakes(worker), NOTHING_ARMED);
});

/** Each is the only work left in its session, and a wake can neither finish nor fail on it until `finishable` runs. */
const unfinishedWork = [
  { work: "a turn that has not run",
    left: `INSERT INTO agent_admissions (session_id, client_message_id, kind, operation_id, identity_id, payer, request_digest, state)
      VALUES ('${SESSION}', 'left', 'model', 'without-native-history', '${IDENTITY}', 'anon', 'left', 'accepted')`,
    finishable: "UPDATE agent_admissions SET state = 'pending' WHERE client_message_id = 'left'" },
  { work: "a bill that is not settled",
    left: "UPDATE agent_settlements SET settled_at = NULL",
    finishable: "UPDATE agent_admissions SET state = 'accepted' WHERE client_message_id = 'first'" },
  { work: "a selection that is not resolved",
    left: `INSERT INTO agent_admissions (session_id, client_message_id, kind, identity_id, payer, request_digest, selection_request)
      VALUES ('${SESSION}', 'left', 'selection', 'another-owner', 'anon', 'left', '{"of":"points","pointIds":["never-offered"],"origin":null,"locale":"ja"}')`,
    finishable: `UPDATE agent_admissions SET identity_id = '${IDENTITY}' WHERE client_message_id = 'left'` },
];

for (const { work, left, finishable } of unfinishedWork) {
  void test(`a session keeps waking while it has ${work}, and stops once that is finished`, async (context) => {
    const { worker } = await businessWorker(context, {}, entry);
    await settleTurn(context, worker);
    await pool.query(left);
    await wake(worker);
    assert.deepEqual(await armedWakes(worker), SCAN_ARMED);
    await pool.query(finishable);
    await wake(worker);
    await wake(worker);
    assert.deepEqual(await armedWakes(worker), NOTHING_ARMED);
  });
}

void test("a wake that cannot read whether work is left keeps waking", async (context) => {
  const { worker } = await businessWorker(context, {}, entry);
  await stoppedSession(context, worker);
  context.after(() => pool.query("ALTER TABLE IF EXISTS agent_settlements_outage RENAME TO agent_settlements"));
  await pool.query("ALTER TABLE agent_settlements RENAME TO agent_settlements_outage");
  const failed = await post(worker, "/wake");
  assert.equal(failed.status, 500, await failed.text());
  assert.deepEqual(await armedWakes(worker), SCAN_ARMED);
});

void test("a stopped session runs its next message to settlement, then stops again", async (context) => {
  const { worker } = await businessWorker(context, {}, entry);
  await stoppedSession(context, worker);
  await settleTurn(context, worker, second);
  await wake(worker);
  assert.deepEqual(await armedWakes(worker), NOTHING_ARMED);
});

void test("a stopped session whose next message is cut off by a restart finishes it with no client retry", { timeout: 90_000 }, async (context) => {
  const { worker, restart } = await businessWorker(context, {}, entry);
  await stoppedSession(context, worker);
  await post(worker, "/quicken");
  const restore = await loseAcceptReply(context);
  const lost = await post(worker, "/submit", second);
  assert.equal(lost.status, 500, await lost.text());
  const settled = await nextNotification(context, "host_test_settled");
  await restore();
  await restart();
  assert.ok(await settled.arrived, "The persisted recurring wake must finish the accepted turn after the restart");
  await assertSettled("second");
});

void test("a message that arrives as the session stops waking arms its own wake, which recovers it", async (context) => {
  const { worker } = await businessWorker(context, {}, entry);
  const restore = await loseAcceptReply(context);
  const raced = await post(worker, "/submit-behind-wake");
  assert.deepEqual(await raced.json(), { wake: "fulfilled", submission: "rejected" });
  assert.deepEqual(await armedWakes(worker), SCAN_ARMED);
  await restore();
  await wake(worker);
  await assertSettled("first");
});
