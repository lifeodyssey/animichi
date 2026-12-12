import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { pool, SESSION } from "./postgres.ts";
import { defaultWorker, chatHeaders, chatBody } from "./default-worker.ts";
import { operationToolsNetwork } from "./operation-tools-fixture.ts";
import { FAST_RECOVERY_SCAN } from "./wake-cadence.ts";

void test("actual BYOK tools use the caller's translation model and requested Chinese locale without platform spending", async (context) => {
  const { worker, requests } = await defaultWorker(context, { TEST_IDENTITY: "member-native", TEST_USER_TYPE: "user" }, operationToolsNetwork(true));
  const observer = await pool.connect();
  context.after(async () => { try { await observer.query("UNLISTEN *"); } finally { observer.release(); } });
  await observer.query("UNLISTEN *");
  await observer.query("LISTEN host_test_settled");
  const settled = once(observer, "notification", { signal: AbortSignal.timeout(30_000) }).then(() => true, () => false);
  const response = await worker.dispatchFetch("https://host.test/v1/chat", { method: "POST", body: chatBody,
    headers: { ...chatHeaders, "x-locale": "zh", "x-byok-provider": "openai-compatible", "x-byok-base-url": "https://api.openai.com/v1", "x-byok-model": "gpt-4.1", "x-byok-key": "private-caller-key" } });
  assert.equal(response.status, 200);
  const wire = await response.text();
  assert.equal(await settled, true);
  assert.equal(requests.length, 3);
  assert.deepEqual(requests.map((request) => request.headers.get("authorization")), Array<string>(3).fill("Bearer private-caller-key"));
  assert.deepEqual(requests.map((request) => new URL(request.url).hostname), Array<string>(3).fill("api.openai.com"));
  const translation = await pool.query<{ payer: string; source: string }>("SELECT payload->'message'->'details'->>'payer' payer,payload->'message'->'details'->>'source' source FROM pi_records WHERE payload->'message'->>'toolName'='translate_anime_title'");
  assert.deepEqual(translation.rows, [{ payer: "byok", source: "llm" }]);
  const city = await pool.query<{ city: string }>("SELECT payload->'message'->'details'->'rows'->0->>'city' city FROM pi_records WHERE payload->'message'->>'toolName'='search_bangumi'");
  assert.deepEqual(city.rows, [{ city: "东京" }]);
  const billing = await pool.query("SELECT scope,requests,input_tokens,output_tokens,cost_usd FROM daily_usage");
  assert.deepEqual(billing.rows, [{ scope: "byok", requests: "3", input_tokens: "90", output_tokens: "60", cost_usd: "0.000000" }]);
  const stored = await pool.query("SELECT value FROM pi_scalar_values UNION ALL SELECT payload FROM pi_records");
  assert.doesNotMatch(JSON.stringify(stored.rows) + wire, /private-caller-key|server-private-key/);
  // The per-turn record of this multi-tool turn: every tool result, per-call usage with the caller's own
  // model identity, and the run's outcome — legacy fields keeping the shape they always had (#2004).
  const historyResponse = await worker.dispatchFetch(`https://host.test/v1/conversations/${SESSION}/messages`);
  assert.equal(historyResponse.status, 200);
  assertHistoryRecord(await historyResponse.json() as HistoryRead);
});

interface HistoryRow { tool_name: string; is_error: boolean; result: string | null }
interface CallRow { kind: string; tool_name?: string; provider: string | null; model: string | null; usage: { input: number; output: number; total_tokens: number; cost: number } }
interface AnswerPart { intent?: string; success?: boolean; status?: string; message?: string; data?: unknown; ui?: unknown; generated_title?: unknown }
interface StepRow { run_id: string; step_index: number; tool_name: string; params: string }
interface HistoryRead { messages: { role: string; response_data: AnswerPart | null }[];
  run: { status: string }; steps: StepRow[]; tool_results: HistoryRow[]; calls: CallRow[]; runs: { status: string; reason?: string }[] }

function assertHistoryRecord(history: HistoryRead): void {
  assert.equal(history.run.status, "succeeded");
  assert.deepEqual(history.runs.map((run) => run.status), ["succeeded"]);
  // Every tool of the turn, including the unregistered call's pre-execution error result.
  assert.deepEqual(history.tool_results.map((row) => ({ tool_name: row.tool_name, is_error: row.is_error, result_null: row.result === null })).sort((a, b) => a.tool_name.localeCompare(b.tool_name)),
    [{ tool_name: "definitely_not_a_tool", is_error: true, result_null: true },
      { tool_name: "respond", is_error: false, result_null: false },
      { tool_name: "search_bangumi", is_error: false, result_null: false },
      { tool_name: "translate_anime_title", is_error: false, result_null: false }]);
  for (const row of history.tool_results.filter((entry) => !entry.is_error)) {
    const result = JSON.parse(row.result ?? "null") as Record<string, unknown>;
    assert.equal("execution" in result, false, "internal annotations never enter the projection");
    assert.doesNotMatch(JSON.stringify(result), /private-caller-key/);
  }
  const translationRow = history.tool_results.find((row) => row.tool_name === "translate_anime_title");
  // The recorded identity is the dialect's provider (`openai` for the openai-compatible family,
  // `byok-headers.ts`), never the family label the caller sent.
  assert.equal((JSON.parse(translationRow?.result ?? "null") as Record<string, unknown>).provider, "openai");
  const fallback = history.calls.find((call) => call.kind === "tool");
  assert.ok(fallback);
  assert.deepEqual({ tool_name: fallback.tool_name, provider: fallback.provider, model: fallback.model },
    { tool_name: "translate_anime_title", provider: "openai", model: "gpt-4.1" });
  assert.deepEqual({ input: fallback.usage.input, output: fallback.usage.output, total: fallback.usage.total_tokens }, { input: 30, output: 20, total: 50 });
  const assistants = history.calls.filter((call) => call.kind === "assistant");
  assert.deepEqual(assistants.map((call) => call.usage.total_tokens), [50, 50], "each generation reports its own usage, never a running total");
  assert.deepEqual(assistants.map((call) => ({ provider: call.provider, model: call.model })),
    Array<{ provider: string; model: string }>(2).fill({ provider: "openai", model: "gpt-4.1" }),
    "each assistant generation carries the caller's own model identity");
  // The complete widened structured answer of this turn, pinned against the recorded result.
  const answer = history.messages.find((message) => message.response_data !== null)?.response_data;
  assert.deepEqual(answer, { intent: "greet_user", success: true, message: "Finished", data: {} });
  // The legacy surface keeps its exact shape: the settled steps of the executed tools, in order.
  assert.deepEqual(history.steps.map((step) => ({ keys: Object.keys(step).sort(), tool_name: step.tool_name, params: JSON.parse(step.params) as object })),
    [{ keys: ["params", "run_id", "step_index", "tool_name"], tool_name: "search_bangumi", params: { bangumi_id: "123" } },
      { keys: ["params", "run_id", "step_index", "tool_name"], tool_name: "translate_anime_title", params: { title: "Original title", target_language: "en" } },
      { keys: ["params", "run_id", "step_index", "tool_name"], tool_name: "respond", params: { kind: "greeting", message: "Finished" } }]);
  assert.equal(history.messages.some((message) => message.role === "user"), true, "the transcript still opens with the asking");
  assert.equal(history.steps.every((step) => step.tool_name !== "definitely_not_a_tool"), true, "a call that never executed has no witness step");
}

void test("a cold default host recovers the accepted operation's Japanese locale and shared GPS before executing catalog tools", async (context) => {
  const resources = await defaultWorker(context, FAST_RECOVERY_SCAN, operationToolsNetwork(false, true));
  const observer = await pool.connect();
  context.after(async () => { try { await observer.query("UNLISTEN *"); } finally { observer.release(); } });
  await observer.query("UNLISTEN *");
  await observer.query("LISTEN host_test_settled");
  const settled = once(observer, "notification", { signal: AbortSignal.timeout(45_000) }).then(() => true, () => false);
  await pool.query("ALTER TABLE agent_open_operations ADD CONSTRAINT host_test_lost_reply CHECK(false)");
  context.after(async () => { await pool.query("ALTER TABLE agent_open_operations DROP CONSTRAINT IF EXISTS host_test_lost_reply"); });
  const response = await resources.worker.dispatchFetch("https://host.test/v1/chat", { method: "POST", headers: { ...chatHeaders, "x-locale": "ja" }, body: JSON.stringify({ messages: [{ role: "user", parts: [{ type: "text", text: "Nearby" }] }], origin_lat: 35.5, origin_lng: 139.5 }) });
  assert.equal(response.status, 500, await response.text());
  await pool.query("ALTER TABLE agent_open_operations DROP CONSTRAINT host_test_lost_reply");
  await resources.restart();
  assert.equal(await settled, true);
  const city = await pool.query<{ city: string }>("SELECT payload->'message'->'details'->'rows'->0->>'city' city FROM pi_records WHERE session_id=$1 AND payload->'message'->>'toolName'='search_bangumi'", [SESSION]);
  assert.deepEqual(city.rows, [{ city: "東京" }]);
  assert.equal(resources.requests.length, 2);
  assert.equal(resources.catalogRequests.length, 2);
  const nearby = resources.catalogRequests.find((request) => new URL(request.url).pathname === "/catalog/nearby");
  assert.ok(nearby);
  assert.deepEqual(await nearby.json(), { lat: 35.5, lng: 139.5, radius_m: 5000 });
});
