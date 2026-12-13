import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { GetSessionHistoryResponse } from "@animichi/contract/session-history-contract";
import type { Entry, UsageRow } from "@earendil-works/pi-agent-core/harness/session";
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
  const records = await pool.query<{ payload: Entry }>("SELECT payload FROM pi_records WHERE session_id=$1 AND kind='entry' ORDER BY seq", [SESSION]);
  const admission = await pool.query<{ operation_id: string }>("SELECT operation_id FROM agent_admissions WHERE session_id=$1 AND client_message_id='native-first'", [SESSION]);
  const runId = admission.rows[0]?.operation_id;
  assert.ok(runId);
  const history = await historyResponse.json() as GetSessionHistoryResponse;
  const usage = await pool.query<{ payload: UsageRow }>("SELECT payload FROM pi_records WHERE session_id=$1 AND kind='usage' ORDER BY seq", [SESSION]);
  assert.deepEqual(history.calls?.map(({ entry_id, seq }) => ({ entry_id, seq })),
    usage.rows.map(({ payload }) => ({ entry_id: payload.entryId, seq: payload.seq })));
  assertHistoryRecord(history, runId, records.rows.map(({ payload }) => payload));
});

function assertHistoryRecord(history: GetSessionHistoryResponse, runId: string, entries: Entry[]): void {
  const { tool_results: tools, calls } = history;
  assert.ok(tools);
  assert.ok(calls);
  assert.deepEqual(history.runs, [{ run_id: runId, status: "succeeded" }]);
  assert.deepEqual(tools.map(({ tool_name }) => tool_name).sort(),
    ["definitely_not_a_tool", "respond", "search_bangumi", "translate_anime_title"]);
  const errorEntry = entries.find((entry) => entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolName === "definitely_not_a_tool");
  assert.ok(errorEntry);
  assert.deepEqual(tools.find(({ tool_name }) => tool_name === "definitely_not_a_tool"), {
    run_id: runId, entry_id: errorEntry.id, seq: errorEntry.seq, tool_call_id: "native-definitely_not_a_tool",
    tool_name: "definitely_not_a_tool", is_error: true, result: null,
  });
  for (const row of tools.filter(({ tool_name }) => tool_name !== "definitely_not_a_tool")) {
    assert.equal(row.is_error, false);
    assert.ok(row.result);
    assert.doesNotMatch(row.result, /"execution"|private-caller-key/);
  }
  const translation = tools.find(({ tool_name }) => tool_name === "translate_anime_title");
  assert.ok(translation);
  assert.deepEqual(JSON.parse(translation.result ?? "null"), { original: "Original title", translated: "Official translated title",
    source: "llm", confidence: 0.6, payer: "byok", provider: "openai", model: "gpt-4.1" });
  const translationCall = calls.find((call) => call.kind === "tool");
  assert.equal(translationCall?.entry_id, translation.entry_id);
  const usage = { input: 30, output: 20, cache_read: 0, cache_write: 0, total_tokens: 50, cost: 0 };
  const assistant = { run_id: runId, kind: "assistant", provider: "openai", model: "gpt-4.1", usage };
  assert.deepEqual(calls.map(({ entry_id: _entry, seq: _seq, ...call }) => call), [assistant,
    { ...assistant, kind: "tool", tool_name: "translate_anime_title" }, assistant]);
  assertLegacyHistory(history, runId, entries);
}

function assertLegacyHistory(history: GetSessionHistoryResponse, runId: string, entries: Entry[]): void {
  const tools = entries.flatMap((entry) => entry.type === "message" && entry.message.role === "toolResult" ? [[entry.message.toolName, entry] as const] : []);
  const byName = new Map(tools);
  const response = byName.get("respond");
  const search = byName.get("search_bangumi");
  const user = entries.find((entry) => entry.type === "message" && entry.message.role === "user");
  assert.ok(response);
  assert.ok(search?.message.role === "toolResult");
  assert.ok(user);
  const { rows } = search.message.details as { rows: unknown[] };
  assert.equal(rows.length, 1);
  assert.deepEqual(history.messages, [
    { role: "user", content: "Hello", response_data: null, operation_id: runId, created_at: new Date(user.timestamp).toISOString() },
    { role: "assistant", content: "Finished", operation_id: runId, created_at: new Date(response.timestamp).toISOString(),
      response_data: { intent: "search_bangumi", success: true, message: "Finished", data: { results: { kind: "bangumi", rows, row_count: 1 } } } },
  ]);
  assert.equal(history.revision, entries.at(-1)?.seq);
  assert.equal(history.next_offset, null);
  assert.deepEqual(history.run, { run_id: runId, status: "succeeded" });
  const step = (tool_name: string, params: object) => ({ tool_name, run_id: runId, step_index: byName.get(tool_name)?.seq, params });
  assert.deepEqual(history.steps?.map((row) => ({ ...row, params: JSON.parse(row.params) as unknown })), [step("search_bangumi", { bangumi_id: "123" }),
    step("translate_anime_title", { title: "Original title", target_language: "en" }), step("respond", { kind: "search", message: "Finished" })]);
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
