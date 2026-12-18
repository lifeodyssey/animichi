import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { getOrThrow } from "@earendil-works/pi-agent-core";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createPilgrimageHarness } from "@animichi/agent/harness";
import { createCatalogClient } from "@animichi/agent/tools";
import { createOperationModels } from "@animichi/agent/models";
import { insertUsage, laneState, operationMeta, operationResult, setValue, StorageBackedSession } from "@earendil-works/pi-agent-core/harness/session";
import { readHistoryStorage } from "../src/agent/views/history.ts";
import { DoubledStorage } from "./doubles/history-storage.ts";

// SUT: the per-turn record the history read projects from what pi already
// persists — every tool result, per-call usage with its model identity, and
// the runs' outcomes. Built on a real Storage implementation so scanUsage
// joining is genuinely exercised, not stubbed (#2004).

const META = { id: "record-session", createdAt: 0, storageVersion: 1 };

/** The translation model's one scripted completion: the fallback's identity and usage are pinned values. */
async function translationFallback() {
  const model = { id: "translate", name: "T", api: "openai-completions" as const, provider: "openai", baseUrl: "https://api.openai.com/v1",
    reasoning: false, input: ["text" as const], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 1000, maxTokens: 100 };
  const chunk = { id: "t", object: "chat.completion.chunk", created: 0, model: "translate",
    choices: [{ index: 0, delta: { content: "Your Name" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } };
  const body = `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
  return { models: await createOperationModels(model, "translation-key", () => Promise.resolve(new Response(body, { headers: { "Content-Type": "text/event-stream" } }))),
    model, payer: "platform" as const };
}

interface Saved { storage: DoubledStorage; read: Awaited<ReturnType<typeof readHistoryStorage>> }

async function savedConversation(t: TestContext, responses: Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0], translate = false): Promise<Saved> {
  const storage = new DoubledStorage({ now: () => 0 });
  const session = new StorageBackedSession(META, storage);
  const provider = fauxProvider();
  provider.setResponses(responses);
  const models = createModels();
  models.setProvider(provider.provider);
  const toolContext: Parameters<typeof createPilgrimageHarness>[0]["toolContext"] = {
    session, branch: "main", locale: "en",
    catalog: createCatalogClient(() => Promise.resolve(Response.json({ outcome: "not_found", reason: "anime_not_found" }))),
    assertAuthorized: () => Promise.resolve(), reserveToolUsage: () => Promise.resolve(),
    ...(translate ? { translation: await translationFallback() } : {}),
  };
  const { harness } = await createPilgrimageHarness({ session, models, model: provider.getModel(), toolContext }, context);
  t.after(() => harness.close(context));
  const lane = await harness.lane("main", context);
  getOrThrow(await lane.prompt("Question", undefined, context));
  return { storage, read: await readHistoryStorage(storage, { offset: 0, limit: 100 }, context) };
}

const lookupThenAnswer = [
  fauxAssistantMessage([fauxText("Looking it up"), fauxToolCall("resolve_anime", { title: "Sound! Euphonium" }, { id: "call-resolve" })], { stopReason: "toolUse" }),
  fauxAssistantMessage(fauxToolCall("respond", { kind: "qa", message: "It is set in Uji." }), { stopReason: "toolUse" }),
];

void test("every tool result of the branch projects scrubbed details as JSON text, error entries null", async (t) => {
  const { read } = await savedConversation(t, lookupThenAnswer);
  assert.deepEqual(read.tool_results?.map((row) => row.tool_name), ["resolve_anime", "respond"]);
  for (const row of read.tool_results ?? []) {
    assert.equal(row.is_error, false);
    assert.equal(typeof row.run_id, "string");
    assert.notEqual(row.result, null);
    const result = JSON.parse(row.result ?? "null") as Record<string, unknown>;
    assert.equal("execution" in result, false, "internal annotations never enter the projected result");
    assert.equal("result_ref" in result, false);
  }
  const respondRow = (read.tool_results ?? []).find((row) => row.tool_name === "respond");
  assert.ok(respondRow !== undefined);
  const respondResult = JSON.parse(respondRow.result ?? "null") as Record<string, unknown>;
  assert.match(String(respondResult.message), /Uji/);
});

void test("per-call usage is never cumulative and carries the assistant's own model identity", async (t) => {
  const { storage, read } = await savedConversation(t, lookupThenAnswer);
  assert.equal(read.calls?.length, 2, "one usage row per assistant generation");
  const calls = read.calls ?? [];
  assert.ok(calls.every((call) => call.kind === "assistant" && call.provider === "faux" && call.model === "faux-1"));
  assert.ok(calls.every((call) => typeof call.run_id === "string"));
  assert.ok(calls.every((call) => call.usage.input > 0 && call.usage.cost >= 0));
  const entries = (await storage.scanEntries({ type: "message" }, context)).filter((entry) => entry.type === "message" && entry.message.role === "assistant");
  const usage = (input: number) => ({ input, output: input + 1, cacheRead: 2, cacheWrite: 3, totalTokens: input * 2 + 5,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.5 } });
  await storage.commit(entries.map((entry, index) => insertUsage({ id: `pinned-${String(index)}`, usage: usage(100 - index * 93), entryId: entry.id, adjustment: false })), context);
  const pinned = (await readHistoryStorage(storage, { offset: 0, limit: 100 }, context)).calls?.filter((call) => call.usage.cost === 0.5) ?? [];
  assert.deepEqual(pinned.map((call) => [call.entry_id, call.usage.input, call.usage.cache_read, call.usage.cache_write]),
    entries.map((entry, index) => [entry.id, 100 - index * 93, 2, 3]), "each row is its own call's exact snake_case usage, never a running total");
});

void test("a translate_anime_title model fallback joins its usage with the recorded provider and model", async (t) => {
  const { read } = await savedConversation(t, [
    fauxAssistantMessage(fauxToolCall("translate_anime_title", { title: "君の名は。", target_language: "en" }, { id: "call-translate" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("respond", { kind: "qa", message: "Your Name" }), { stopReason: "toolUse" }),
  ], true);
  const fallback = read.calls?.find((call) => call.kind === "tool");
  assert.ok(fallback);
  assert.equal(fallback.tool_name, "translate_anime_title");
  assert.deepEqual({ provider: fallback.provider, model: fallback.model }, { provider: "openai", model: "translate" });
  assert.deepEqual({ input: fallback.usage.input, output: fallback.usage.output, total: fallback.usage.total_tokens }, { input: 10, output: 2, total: 12 });
  const row = read.tool_results?.find((tool) => tool.tool_name === "translate_anime_title");
  const details = JSON.parse(row?.result ?? "null") as Record<string, unknown>;
  assert.equal(details.payer, "platform", "the billing-tier label is not a secret");
  assert.equal(details.provider, "openai");
});

void test("the runs list carries the main-lane outcome and the latest stays singular", async (t) => {
  const saved = await savedConversation(t, lookupThenAnswer);
  assert.equal(saved.read.runs?.length, 1);
  const [only] = saved.read.runs ?? [];
  assert.ok(only);
  assert.equal(only.status, "succeeded");
  assert.equal(only.run_id, saved.read.run?.run_id);
});

void test("record rows span the full branch on every transcript page", async (t) => {
  const { storage, read } = await savedConversation(t, lookupThenAnswer);
  const page = await readHistoryStorage(storage, { offset: 1, limit: 1 }, context);
  assert.deepEqual(page.messages, read.messages.slice(1, 2));
  assert.deepEqual(page.tool_results, read.tool_results);
  assert.deepEqual(page.calls, read.calls);
  assert.deepEqual(page.runs, read.runs);
});

void test("an empty branch orders active and zero-entry terminal runs by start time", async () => {
  const storage = new DoubledStorage({ now: () => 0 });
  await storage.commit([
    setValue(operationMeta("active"), { operationId: "active", lane: "main", sourceTipId: null, startedAt: 1, intent: { kind: "run", promptEntryIds: [] } }),
    setValue(operationResult("finished"), { operationId: "finished", kind: "run", status: "completed", fromTipId: null, tipId: null, startedAt: 2, endedAt: 3 }),
    setValue(laneState("main"), { currentOperationId: "active", lastOperationId: "finished", inbox: [] }),
  ], context);
  const read = await readHistoryStorage(storage, { offset: 0, limit: 10 }, context);
  assert.deepEqual(read.messages, []);
  assert.deepEqual(read.runs, [{ run_id: "active", status: "running" }, { run_id: "finished", status: "succeeded" }]);
});

void test("a run caught mid-commit in both scans ends terminal once, its main metadata confirming attribution", async (t) => {
  const { storage, read } = await savedConversation(t, lookupThenAnswer);
  assert.ok(read.runs?.every((run) => run.status === "succeeded"));
  // A zero-entry run whose terminal transaction replaced its metadata with a result between the two scans:
  // neither the lane's latest nor admitted, its entries unclaimed — only the metadata this same read saw
  // still says it ran on main, and that must be enough for the terminal result to supersede the echo.
  await storage.commit([
    setValue(operationMeta("op-stuck"), { operationId: "op-stuck", lane: "main", sourceTipId: null, startedAt: 99, intent: { kind: "run", promptEntryIds: [] } }),
    setValue(operationResult("op-stuck"), { operationId: "op-stuck", kind: "run", status: "failed", fromTipId: null, tipId: null, startedAt: 99, endedAt: 100 }),
  ], context);
  const after = await readHistoryStorage(storage, { offset: 0, limit: 100 }, context);
  const stuck = (after.runs ?? []).filter((run) => run.run_id === "op-stuck");
  assert.equal(stuck.length, 1, "the overlapping run is emitted exactly once");
  assert.deepEqual(stuck[0], { run_id: "op-stuck", status: "failed", reason: "internal_error" }, "the terminal result supersedes the active metadata");
});

void test("usage rows of a failed turn are never hidden when its question is retried", async (t) => {
  const failure = fauxAssistantMessage([], { stopReason: "error", errorMessage: "the model went away" });
  const lookup = fauxAssistantMessage([fauxText("Looking it up"), fauxToolCall("plan_route", { search_result_ref: "result-ref-7f3a" }, { id: "call-plan" })], { stopReason: "toolUse" });
  const storage = new DoubledStorage({ now: () => 0 });
  const session = new StorageBackedSession(META, storage);
  const provider = fauxProvider();
  provider.setResponses([failure, lookup, failure,
    fauxAssistantMessage(fauxToolCall("respond", { kind: "qa", message: "It is set in Uji." }), { stopReason: "toolUse" })]);
  const models = createModels();
  models.setProvider(provider.provider);
  const toolContext = { session, branch: "main", locale: "en",
    catalog: createCatalogClient(() => Promise.resolve(Response.json({ outcome: "not_found", reason: "anime_not_found" }))),
    assertAuthorized: () => Promise.resolve(), reserveToolUsage: () => Promise.resolve() };
  const { harness } = await createPilgrimageHarness({ session, models, model: provider.getModel(), toolContext }, context);
  t.after(() => harness.close(context));
  const lane = await harness.lane("main", context);
  for (let asking = 0; asking < 3; asking++) await lane.prompt("Where is it set?", undefined, context).then(() => undefined, () => undefined);
  const read = await readHistoryStorage(storage, { offset: 0, limit: 100 }, context);
  assert.equal(read.messages.filter((message) => message.role === "user").length, 1, "the transcript folds the retried askings");
  const calls = read.calls ?? [];
  const runs = read.runs ?? [];
  assert.ok(calls.length >= 3, "every run's recorded usage stays visible, retried or not");
  assert.ok(new Set(calls.map((call) => call.run_id)).size >= 3, "the usage rows of all three runs are visible");
  const statuses = runs.map((run) => run.status);
  assert.deepEqual(statuses.filter((status) => status === "failed").length, 2, "both failed runs keep their outcome");
  assert.ok(statuses.includes("succeeded"));
  assert.equal(runs.at(-1)?.run_id, read.run?.run_id);
});
