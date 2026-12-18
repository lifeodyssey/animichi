import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { getOrThrow } from "@earendil-works/pi-agent-core";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { branchTip, insertEntry, insertUsage, operationResult, setValue, StorageBackedSession } from "@earendil-works/pi-agent-core/harness/session";
import type { CompactionEntry, MessageEntry } from "@earendil-works/pi-agent-core/harness/session";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import { createPilgrimageHarness } from "@animichi/agent/harness";
import { createCatalogClient } from "@animichi/agent/tools";
import { selectionEntryData } from "@animichi/agent/selection-entry";
import { readHistoryStorage } from "../src/agent/views/history.ts";
import { DoubledStorage } from "./doubles/history-storage.ts";

// SUT: what the widened projection refuses to publish. One test per filtered
// category (#2004): thinking blocks, compaction summaries and usage, custom
// entries, other lanes, credential and key material, and internal tool
// annotations. Each is mutation-proven: dropping its filter turns it red.

const META = { id: "filter-session", createdAt: 0, storageVersion: 1 };
const RESPOND = fauxAssistantMessage(fauxToolCall("respond", { kind: "qa", message: "It is set in Uji." }), { stopReason: "toolUse" });

async function turn(t: TestContext, responses: Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0]) {
  const storage = new DoubledStorage({ now: () => 0 });
  const session = new StorageBackedSession(META, storage);
  const provider = fauxProvider();
  provider.setResponses(responses);
  const models = createModels();
  models.setProvider(provider.provider);
  const { harness } = await createPilgrimageHarness({ session, models, model: provider.getModel(), toolContext: {
    session, branch: "main", locale: "en",
    catalog: createCatalogClient(() => Promise.resolve(Response.json({ outcome: "not_found", reason: "anime_not_found" }))),
    assertAuthorized: () => Promise.resolve(), reserveToolUsage: () => Promise.resolve() } }, context);
  t.after(() => harness.close(context));
  const lane = await harness.lane("main", context);
  getOrThrow(await lane.prompt("Question", undefined, context));
  return { storage, session };
}

async function injectToolResult(storage: DoubledStorage, message: Extract<MessageEntry["message"], { role: "toolResult" }>) {
  const parentId = (await storage.getValue(branchTip("main"), context))?.value ?? null;
  const id = "fixture-tool-result";
  await storage.commit([insertEntry({ id, parentId, type: "message", message }), setValue(branchTip("main"), id)], context);
}

void test("thinking content never enters a message or any projected field", async (t) => {
  const { storage } = await turn(t, [fauxAssistantMessage([fauxThinking("secret chain of thought"), fauxText("Looking"), fauxToolCall("respond", { kind: "qa", message: "Answer." })], { stopReason: "toolUse" })]);
  const read = await readHistoryStorage(storage, { offset: 0, limit: 100 }, context);
  assert.doesNotMatch(JSON.stringify(read), /secret chain of thought/);
});

void test("compaction entries and their usage rows never enter any list", async (t) => {
  const { storage } = await turn(t, [RESPOND]);
  const tip = (await storage.getValue(branchTip("main"), context))?.value ?? null;
  const compaction: Omit<CompactionEntry, "seq" | "timestamp"> = { id: "injected-compaction", parentId: tip, type: "compaction",
    summary: "compacted secret summary", retainedTail: [], tokensBefore: 100, fromHook: false };
  await storage.commit([insertEntry(compaction), setValue(branchTip("main"), "injected-compaction"),
    insertUsage({ id: "injected-compaction-usage", entryId: "injected-compaction", adjustment: false,
      usage: { input: 999, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 1000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } })], context);
  const read = await readHistoryStorage(storage, { offset: 0, limit: 100 }, context);
  assert.doesNotMatch(JSON.stringify(read.messages), /compacted secret summary/);
  assert.equal(read.calls?.some((call) => call.usage.input === 999), false, "usage hanging on a compaction entry is not a call");
});

void test("usage rows of adjustments and of no entry are never reported", async (t) => {
  const { storage } = await turn(t, [RESPOND]);
  const entries = (await storage.scanEntries({ type: "message" }, context)).filter((entry) => entry.type === "message" && entry.message.role === "assistant");
  const usage = { input: 777, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 778, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  await storage.commit([
    insertUsage({ id: "injected-adjustment", usage, entryId: entries[0]?.id, adjustment: true }),
    insertUsage({ id: "injected-orphan", usage, adjustment: false }),
    insertUsage({ id: "injected-ghost", usage, entryId: "no-such-entry", adjustment: false }),
  ], context);
  const read = await readHistoryStorage(storage, { offset: 0, limit: 100 }, context);
  assert.equal(read.calls?.some((call) => call.usage.input === 777), false, "adjustment, orphaned and dangling rows are all dropped");
});

void test("custom entries that are not selections never enter the transcript", async (t) => {
  const { storage, session } = await turn(t, [RESPOND]);
  const branch = await session.branch("main", context);
  assert.ok(branch);
  const data = selectionEntryData("fixture-selection", {
    request: { of: "points", pointIds: [], origin: null, locale: "en" }, step: "plan_selected", status: "empty",
    clarificationId: null, rows: [], omitted: [], currentAnime: null,
    response: { intent: "plan_selected", message: "Internal custom answer", status: "empty", data: {} },
  });
  await branch.appendCustomEntry("animichi.internal", data, context);
  const read = await readHistoryStorage(storage, { offset: 0, limit: 100 }, context);
  assert.doesNotMatch(JSON.stringify(read.messages), /Internal custom answer/);
  assert.equal(read.tool_results?.some((row) => row.result?.includes("Internal custom answer")), false);
});

void test("another branch's entries, usage and results never enter the main projection", async (t) => {
  const { storage, session } = await turn(t, [RESPOND]);
  const sibling = await session.createBranch("sibling", null, context);
  const entryId = await sibling.appendMessage(fauxAssistantMessage("Other branch words"), context);
  await storage.commit([insertUsage({ id: "injected-sibling-usage", entryId, adjustment: false,
    usage: { input: 555, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 556, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } })], context);
  await session.setValue(operationResult("sibling-run"), { operationId: "sibling-run", kind: "run", status: "completed", fromTipId: null, tipId: entryId, startedAt: 0, endedAt: 0 }, context);
  const read = await readHistoryStorage(storage, { offset: 0, limit: 100 }, context);
  assert.doesNotMatch(JSON.stringify(read.messages), /Other branch words/);
  assert.equal(read.calls?.some((call) => call.usage.input === 555), false);
  assert.equal(read.runs?.some((run) => run.run_id === "sibling-run"), false, "a run that claimed only a sibling branch is not a main run");
});

void test("credential key names and key-shaped values never survive the projected result", async (t) => {
  const { storage } = await turn(t, [RESPOND]);
  await injectToolResult(storage, { role: "toolResult", toolCallId: "call-forged", toolName: "forged", isError: false, timestamp: 0,
    content: [{ type: "text", text: "raw" }],
    details: { visible: "kept", api_key: "token-fixture-api", access_token: "token-fixture-access", authorization: "Bearer token-fixture",
      nested: { clientSecret: "token-fixture-secret", value: "token-fixture-key" }, payer: "byok" } });
  const read = await readHistoryStorage(storage, { offset: 0, limit: 100 }, context);
  const forged = (read.tool_results ?? []).find((row) => row.tool_name === "forged");
  assert.ok(forged !== undefined);
  const result = JSON.parse(forged.result ?? "null") as Record<string, unknown>;
  assert.equal(result.visible, "kept");
  assert.equal(result.payer, "byok", "the billing-tier label is a value, not a key");
  assert.equal("api_key" in result || "access_token" in result || "authorization" in result, false);
  assert.doesNotMatch(forged.result ?? "", /token-fixture-access|Bearer token-fixture|token-fixture-secret|clientSecret/);
});

// Synthetic fixtures assembled from the prefixes matched by SecretScrub.
const SK_PROBE = ["sk", "fixture-fixture-fixture"].join("-");
const BEARER_PROBE = ["Bearer", "fixture-fixture-fixture"].join(" ");

void test("key-shaped values under ordinary property names and in answer text are shape-scrubbed", async (t) => {
  const { storage } = await turn(t, [RESPOND]);
  await injectToolResult(storage, { role: "toolResult", toolCallId: "call-shaped", toolName: "respond", isError: false, timestamp: 0,
    content: [{ type: "text", text: "raw" }],
    details: { intent: "search_nearby", message: `prefix ${SK_PROBE} suffix`, data: { results: { summary: { echo: BEARER_PROBE } } },
      session: { internal: "private state" }, route_history: [{ internal: "private route" }], debug: { internal: "private trace" },
      errors: [{ code: "internal", message: "private diagnostic" }], session_digest: "internal digest", revision: 54 } });
  const read = await readHistoryStorage(storage, { offset: 0, limit: 100 }, context);
  const forged = (read.tool_results ?? []).find((row) => row.tool_call_id === "call-shaped");
  assert.ok(forged !== undefined);
  const projected = { intent: "search_nearby", message: "prefix [redacted] suffix", data: { results: { summary: { echo: "[redacted]" } } } };
  assert.deepEqual(JSON.parse(forged.result ?? "null"), projected);
  assert.deepEqual(read.messages.at(-1)?.response_data, { ...projected, success: true });
  assert.ok(!JSON.stringify(read).includes(BEARER_PROBE));
});

void test("provider-issued identity strings are shape-scrubbed on error results and recorded calls", async (t) => {
  const { storage } = await turn(t, [RESPOND]);
  await injectToolResult(storage, { role: "toolResult", toolCallId: `call-${SK_PROBE}`, toolName: `forged-${SK_PROBE}`, isError: true, timestamp: 0,
    content: [{ type: "text", text: "boom" }], details: { provider: SK_PROBE, model: BEARER_PROBE } });
  const assistant = fauxAssistantMessage("Assistant words");
  const usage = { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  await storage.commit([
    insertEntry({ id: "assistant-identity", type: "message", parentId: "fixture-tool-result", message: { ...assistant, provider: SK_PROBE, model: BEARER_PROBE } }),
    setValue(branchTip("main"), "assistant-identity"),
    insertUsage({ id: "tool-identity-usage", entryId: "fixture-tool-result", usage, adjustment: false }),
    insertUsage({ id: "assistant-identity-usage", entryId: "assistant-identity", usage, adjustment: false }),
  ], context);
  const read = await readHistoryStorage(storage, { offset: 0, limit: 100 }, context);
  const toolResult = read.tool_results?.find((row) => row.entry_id === "fixture-tool-result");
  assert.deepEqual({ id: toolResult?.tool_call_id, name: toolResult?.tool_name, result: toolResult?.result },
    { id: "call-[redacted]", name: "forged-[redacted]", result: null });
  assert.deepEqual(read.calls?.slice(-2).map(({ tool_name, provider, model }) => ({ tool_name, provider, model })), [
    { tool_name: "forged-[redacted]", provider: "[redacted]", model: "[redacted]" },
    { tool_name: undefined, provider: "[redacted]", model: "[redacted]" },
  ]);
});

void test("byok material keys never survive while the payer label does", async (t) => {
  const { storage } = await turn(t, [RESPOND]);
  await injectToolResult(storage, { role: "toolResult", toolCallId: "call-keys", toolName: "forged", isError: false, timestamp: 0,
    content: [{ type: "text", text: "raw" }],
    details: { byok_key: "k", "x-byok-key": "k", "x-byok-base-url": "https://example.invalid", private_key: "k", payer: "byok" } });
  const read = await readHistoryStorage(storage, { offset: 0, limit: 100 }, context);
  const forged = (read.tool_results ?? []).find((row) => row.tool_call_id === "call-keys");
  assert.ok(forged !== undefined);
  const result = JSON.parse(forged.result ?? "null") as Record<string, unknown>;
  assert.deepEqual(Object.keys(result), ["payer"], JSON.stringify(result));
});

void test("internal tool annotations never enter the projected result", async (t) => {
  const { storage } = await turn(t, [RESPOND]);
  await injectToolResult(storage, { role: "toolResult", toolCallId: "call-annotated", toolName: "forged", isError: false, timestamp: 0,
    content: [{ type: "text", text: "raw internal result_ref-9 handle" }],
    details: { visible: "kept", execution: { toolCallId: "call-annotated", args: {} }, frozenSummary: "s", executedFacts: [],
      closure: { intent: "x" }, source_ref: "source-ref-1", result_ref: "result-ref-9",
      session: { internal: "private state" }, route_history: [{ internal: "private route" }], debug: { internal: "private trace" }, errors: ["private diagnostic"] } });
  const read = await readHistoryStorage(storage, { offset: 0, limit: 100 }, context);
  const forged = (read.tool_results ?? []).find((row) => row.tool_call_id === "call-annotated");
  assert.ok(forged !== undefined);
  assert.deepEqual(JSON.parse(forged.result ?? "null"), { visible: "kept" });
  assert.doesNotMatch(forged.result ?? "", /result-ref-9/, "the raw content text is never the projected result");
});

void test("an error tool result projects a null result and never the raw exception text", async (t) => {
  const { storage } = await turn(t, [RESPOND]);
  await injectToolResult(storage, { role: "toolResult", toolCallId: "call-error", toolName: "forged", isError: true, timestamp: 0,
    content: [{ type: "text", text: "boom: internal file /var/lib/secrets" }],
    details: { visible: "kept" } });
  const read = await readHistoryStorage(storage, { offset: 0, limit: 100 }, context);
  const forged = (read.tool_results ?? []).find((row) => row.tool_call_id === "call-error");
  assert.ok(forged !== undefined);
  assert.equal(forged.is_error, true);
  assert.equal(forged.result, null);
  assert.doesNotMatch(JSON.stringify(read.tool_results), /internal file/);
});
