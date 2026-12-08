import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { getOrThrow } from "@earendil-works/pi-agent-core";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { MemorySessionRepo, type Session } from "@earendil-works/pi-agent-core/harness/session";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createPilgrimageHarness } from "@animichi/agent/harness";
import { createCatalogClient } from "@animichi/agent/tools";
import { readHistoryStorage } from "../src/agent/views/history.ts";

// SUT: what a saved conversation shows of a turn that called tools. It shows
// what was said and answered, never the calls, and still lists every step.

const REF = "result-ref-7f3a";
const respond = (message: string) => fauxAssistantMessage(fauxToolCall("respond", { kind: "qa", message }), { stopReason: "toolUse" });
const call = (name: string, args: Record<string, string>) => fauxToolCall(name, args, { id: `call-${name}` });
const turns = [
  fauxAssistantMessage([fauxText("Let me look that up with sk-private123456."), call("resolve_anime", { title: "Sound! Euphonium" })], { stopReason: "toolUse" }),
  respond("It is set in Uji."),
  fauxAssistantMessage(call("plan_route", { search_result_ref: REF }), { stopReason: "toolUse" }),
  respond("There is no route yet."),
];
const failedTurns = [
  respond("It is set in Uji."),
  fauxAssistantMessage(call("plan_route", { search_result_ref: REF }), { stopReason: "toolUse" }),
  fauxAssistantMessage([], { stopReason: "error", errorMessage: "the model went away" }),
];

async function savedConversation(t: TestContext, responses = turns): Promise<Session> {
  const session = await new MemorySessionRepo({ now: () => 0 }).create({ id: "history-calls" }, context);
  const provider = fauxProvider(), models = createModels();
  provider.setResponses(responses);
  models.setProvider(provider.provider);
  const { harness } = await createPilgrimageHarness({ session, models, model: provider.getModel(), toolContext: { session, branch: "main", locale: "en",
    catalog: createCatalogClient(() => Promise.resolve(Response.json({ outcome: "not_found", reason: "anime_not_found" }))),
    assertAuthorized: () => Promise.resolve(), reserveToolUsage: () => Promise.resolve() } }, context);
  t.after(() => harness.close(context));
  const lane = await harness.lane("main", context);
  getOrThrow(await lane.prompt("Where is it set?", undefined, context));
  getOrThrow(await lane.prompt("Plan me a route.", undefined, context));
  return session;
}

const wholePage = (session: Session) => readHistoryStorage(session, { offset: 0, limit: 100 }, context);

async function pages(session: Session, limit: number) {
  const read = [await readHistoryStorage(session, { offset: 0, limit }, context)];
  for (let next = read[0]?.next_offset; next != null; next = read.at(-1)?.next_offset) read.push(await readHistoryStorage(session, { offset: next, limit }, context));
  return { messages: read.flatMap((page) => page.messages), steps: read.flatMap((page) => page.steps ?? []) };
}

void test("a saved turn shows what was said and answered", async (t) => {
  const { messages } = await wholePage(await savedConversation(t));
  assert.deepEqual(messages.map((message) => `${message.role}: ${message.content}`), [
    "user: Where is it set?", "assistant: Let me look that up with [redacted].", "assistant: It is set in Uji.",
    "user: Plan me a route.", "assistant: There is no route yet.",
  ]);
});

void test("a saved turn shows nothing of the calls behind it", async (t) => {
  const { messages } = await wholePage(await savedConversation(t));
  assert.doesNotMatch(JSON.stringify(messages), /tool_calls|resolve_anime|plan_route|respond|search_result_ref|call-/);
  assert.equal(JSON.stringify(messages).includes(REF), false);
});

void test("a saved conversation lists the steps of calls that said nothing", async (t) => {
  const { steps } = await wholePage(await savedConversation(t));
  assert.deepEqual(steps?.map((step) => step.tool_name), ["resolve_anime", "respond", "plan_route", "respond"]);
});

for (const limit of [1, 2, 3, 4]) {
  void test(`reading ${String(limit)} at a time misses and repeats nothing`, async (t) => {
    const session = await savedConversation(t);
    const { messages, steps } = await wholePage(session);
    assert.deepEqual(await pages(session, limit), { messages, steps });
  });
}

for (const limit of [1, 2, 3, 100]) {
  void test(`a last turn that failed before its answer keeps its steps, read ${String(limit)} at a time`, async (t) => {
    const { messages, steps } = await pages(await savedConversation(t, failedTurns), limit);
    assert.equal(messages.at(-1)?.content, "Plan me a route.");
    assert.deepEqual(steps.map((step) => step.tool_name), ["respond", "plan_route"]);
  });
}
