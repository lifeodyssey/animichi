import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { pool, SESSION } from "./postgres.ts";
import { nextNotification } from "./notification.ts";
import { businessWorker, submission } from "./worker.ts";

/**
 * The production budget is 100 s; the lane shortens it so the bound is verified without waiting it out,
 * but not below the work the host does before the first model request — session open, harness attach,
 * the durable acceptance reads. That work is the host's, not this test's, and at 300 ms a loaded runner
 * spent the whole budget before the request existed: the lane failed on `requests: 0` while the code it
 * guards was correct.
 */
const DEADLINE_MS = 5_000;

/** The settlement notification is a backstop; the turn's own budget is what must end the turn. */
const BOUND_MS = 30_000;

interface AdmittedTurn { operation_id: string; state: string; reason: string | null; refunded: boolean }

async function settlementObserver(context: TestContext) {
  const observer = await pool.connect();
  context.after(async () => { try { await observer.query("UNLISTEN *"); } finally { observer.release(); } });
  await observer.query("UNLISTEN *");
  await observer.query("LISTEN host_test_settled");
  return { settled: once(observer, "notification", { signal: AbortSignal.any([context.signal, AbortSignal.timeout(BOUND_MS)]) }).then(() => true, () => false) };
}

async function admittedTurn(): Promise<AdmittedTurn[]> {
  const plan = "SELECT operation_id, state, rejection_reason AS reason, quota_refunded_at IS NOT NULL AS refunded FROM agent_admissions WHERE client_message_id = 'first'";
  return (await pool.query<AdmittedTurn>(plan)).rows;
}

async function reservedCount(): Promise<string | undefined> {
  const plan = "SELECT message_count::text AS count FROM anon_daily_message_count WHERE anon_id = $1 ORDER BY usage_date DESC LIMIT 1";
  return (await pool.query<{ count: string }>(plan, [submission.identityId])).rows[0]?.count;
}

async function terminalStatuses(operationId: string): Promise<string[]> {
  const plan = "SELECT value->>'status' AS status FROM pi_scalar_values WHERE namespace='pi.result' AND key=$1";
  return (await pool.query<{ status: string }>(plan, [operationId])).rows.map((row) => row.status);
}

void test("an abandoned client turn settles inside its budget instead of waiting for the provider", { timeout: 90_000 }, async (context) => {
  const { worker } = await businessWorker(context, { TEST_TURN_DEADLINE_MS: String(DEADLINE_MS) });
  const { settled } = await settlementObserver(context);
  const abandoned = await worker.dispatchFetch("https://host.test/abandon", { method: "POST", body: JSON.stringify(submission) });
  assert.equal(abandoned.status, 200, await abandoned.clone().text());
  assert.equal(await settled, true, "The turn must settle with no client left on the watch");
  const admitted = await admittedTurn();
  const turn = admitted[0];
  assert.ok(turn, "The abandoned turn must leave exactly one admission");
  assert.deepEqual({ state: turn.state, reason: turn.reason, refunded: turn.refunded },
    { state: "settled", reason: "deadline_exceeded", refunded: false });
  assert.equal(await reservedCount(), "1", "A timed-out round must keep the count it reserved");
  assert.deepEqual(await terminalStatuses(turn.operation_id), ["aborted"]);
  const requests = await worker.dispatchFetch("https://host.test/provider-report", { method: "POST", body: JSON.stringify(submission) });
  assert.deepEqual(await requests.json(), { requests: 1 }, "The budget boundary must stop the turn before a second model request");
});

void test("a deadline-ended turn's completed-call usage and failure reason survive its retry in the history read", { timeout: 90_000 }, async (context) => {
  const { worker } = await businessWorker(context, { TEST_TURN_DEADLINE_MS: String(DEADLINE_MS), TEST_DEADLINE_COMPLETED_FIRST: "true" });
  const { settled } = await settlementObserver(context);
  const abandoned = await worker.dispatchFetch("https://host.test/abandon", { method: "POST", body: JSON.stringify(submission) });
  assert.equal(abandoned.status, 200, await abandoned.clone().text());
  assert.equal(await settled, true, "The deadline turn must settle with no client left on the watch");
  const admitted = await admittedTurn();
  const timedOut = admitted.find((row) => row.reason === "deadline_exceeded");
  assert.ok(timedOut, "the first asking ends deadline_exceeded");
  // The terminal commit follows the retry's user entry, so the notification fences the history read.
  const terminal = await nextNotification(context, "host_test_terminal");
  const retry = await worker.dispatchFetch("https://host.test/abandon", { method: "POST", body: JSON.stringify({ ...submission, clientMessageId: "second" }) });
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), { status: 200 });
  const retried = (await pool.query<AdmittedTurn>(
    "SELECT operation_id, state, rejection_reason AS reason, quota_refunded_at IS NOT NULL AS refunded FROM agent_admissions WHERE client_message_id = 'second'")).rows[0];
  assert.ok(retried, "the retry leaves its own admission");
  assert.equal(await terminal.arrived, retried.operation_id, "the retry's terminal commit is visible");
  assert.deepEqual(await terminalStatuses(retried.operation_id), ["completed"]);
  const historyResponse = await worker.dispatchFetch(`https://host.test/v1/conversations/${SESSION}/messages`);
  assert.equal(historyResponse.status, 200, await historyResponse.clone().text());
  interface CallRow { run_id: string | null; kind: string; usage: { input: number; output: number; total_tokens: number } }
  const history = await historyResponse.json() as {
    messages: { role: string; content: string; operation_id?: string }[];
    runs: { run_id: string; status: string; reason?: string }[];
    calls: CallRow[];
    tool_results: { run_id: string | null; tool_call_id: string; tool_name: string; is_error: boolean; result: string | null }[];
  };
  const askings = history.messages.filter((message) => message.role === "user");
  assert.equal(askings.length, 1, "the transcript folds the timed-out asking behind the retry");
  assert.equal(askings[0]?.operation_id, retried.operation_id, "the visible asking belongs to the retry, not the folded run");
  assert.equal(history.runs.find((run) => run.run_id === retried.operation_id)?.status, "succeeded", "the retry's own outcome is in the per-run list");
  const failed = history.runs.find((run) => run.run_id === timedOut.operation_id);
  assert.deepEqual({ status: failed?.status, reason: failed?.reason }, { status: "failed", reason: "deadline_exceeded" });
  const recorded = history.calls.filter((call) => call.run_id === timedOut.operation_id && call.usage.total_tokens > 0);
  assert.ok(recorded.length > 0, "the completed first call's non-zero usage row survives the retry folding");
  assert.ok(history.calls.some((call) => call.kind === "assistant"), "assistant generations join their usage rows");
  const refused = history.tool_results.find((row) => row.tool_call_id === "deadline-invalid-radius");
  assert.deepEqual(refused && { run_id: refused.run_id, tool_name: refused.tool_name, is_error: refused.is_error, result: refused.result },
    { run_id: timedOut.operation_id, tool_name: "search_nearby", is_error: true, result: null });
});
