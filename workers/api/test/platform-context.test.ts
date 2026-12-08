import assert from "node:assert/strict";
import test from "node:test";
import { getOrThrow } from "@earendil-works/pi-agent-core";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { BYOK_DIALECTS } from "../src/agent/byok/byok-family.ts";
import { readHistoryStorage } from "../src/agent/views/history.ts";
import { memberModels, platformModels, reopened, says, scriptedProvider, storedAnswer, storedConversation, tokensOf } from "./long-conversation.ts";

// SUT: how much of a conversation the platform pays to send. It holds at most 200,000 tokens; past that the
// older messages are dropped without asking a model, so it costs neither money nor the turn's 100 seconds.
const LIMIT_TOKENS = 200_000;

void test("the platform model is looked up with a context of 200,000 tokens", async () => {
  const { models, model } = await platformModels(globalThis.fetch);
  assert.equal(models.getModel(model.provider, model.id)?.contextWindow, LIMIT_TOKENS);
});

void test("a conversation already far past the limit answers its next question in one request within it", async (t) => {
  const { sent, fetch } = scriptedProvider([{ text: "The answer." }]);
  const { lane } = await reopened(t, storedConversation(600_000), await platformModels(fetch));
  getOrThrow(await lane.prompt("And what about Kyoto?", undefined, context));
  assert.equal(sent.length, 1);
  assert.ok(tokensOf(sent[0]) < LIMIT_TOKENS, `${String(tokensOf(sent[0]))} tokens`);
  assert.ok(says(sent[0], "And what about Kyoto?"));
  assert.ok((sent[0]?.max_completion_tokens ?? sent[0]?.max_tokens ?? 0) > 1_000);
});

void test("a turn that its own tool result takes past the limit goes on within it", async (t) => {
  const provider = scriptedProvider([{ tool: "resolve_anime", args: { title: "Your Name" }, promptTokens: 183_000 }, { text: "The answer." }]);
  const { lane } = await reopened(t, storedConversation(176_000), await platformModels(provider.fetch), { outcome: "resolved", match: { bangumi_id: "1", title: "b".repeat(40_000) } });
  getOrThrow(await lane.prompt("Find Your Name", undefined, context));
  assert.equal(provider.sent.length, 2);
  assert.ok(tokensOf(provider.sent[0]) > 150_000, "the turn must start below the limit, not far below it");
  assert.ok(tokensOf(provider.sent[1]) < 60_000, `${String(tokensOf(provider.sent[1]))} tokens`);
  assert.ok(says(provider.sent[1], "Find Your Name"));
});

void test("a tool result larger than what a compaction keeps still drops the messages before it", async (t) => {
  const provider = scriptedProvider([{ tool: "resolve_anime", args: { title: "Your Name" }, promptTokens: 161_000 }, { text: "The answer." }]);
  const { lane } = await reopened(t, storedConversation(160_000), await platformModels(provider.fetch), { outcome: "resolved", match: { bangumi_id: "1", title: "b".repeat(160_000) } });
  getOrThrow(await lane.prompt("Find Your Name", undefined, context));
  assert.equal(provider.sent.length, 2);
  assert.ok(tokensOf(provider.sent[1]) < 60_000, `${String(tokensOf(provider.sent[1]))} tokens`);
  assert.ok(says(provider.sent[1], "Find Your Name"));
});

void test("a question after a turn that ended past the limit still follows on from that turn", async (t) => {
  const provider = scriptedProvider([{ tool: "resolve_anime", args: { title: "Your Name" }, promptTokens: 182_900 },
    { tool: "respond", args: { kind: "qa", message: "It is set in Tokyo." }, promptTokens: 183_900 }, { text: "The answer." }]);
  const { lane, session } = await reopened(t, storedConversation(176_000, 1_000), await platformModels(provider.fetch), { outcome: "resolved", match: { bangumi_id: "1", title: "Your Name" } });
  getOrThrow(await lane.prompt("Where is Your Name set?", undefined, context));
  getOrThrow(await lane.prompt("And the second one?", undefined, context));
  assert.equal((await session.findEntries({ type: "compaction" }, context)).length, 1);
  assert.ok(says(provider.sent[2], '"Where is Your Name set?"'));
  assert.ok(tokensOf(provider.sent[2]) > 15_000, `${String(tokensOf(provider.sent[2]))} tokens`);
});

void test("a short conversation whose last answer reports an old, larger size keeps every message", async (t) => {
  const { sent, fetch } = scriptedProvider([{ text: "The answer." }]);
  const { lane } = await reopened(t, [...storedConversation(8_000, 1_000), { role: "user", content: "Last question", timestamp: Date.now() }, storedAnswer("Last answer", 900_000)], await platformModels(fetch));
  getOrThrow(await lane.prompt("And what about Kyoto?", undefined, context));
  assert.ok(says(sent[0], '"Question 0"'));
  assert.ok(says(sent[0], '"Last question"'));
});

void test("the model still reads the latest messages and what was said before them", async (t) => {
  const { sent, fetch } = scriptedProvider([{ text: "The answer." }]);
  const { lane } = await reopened(t, storedConversation(240_000), await platformModels(fetch));
  getOrThrow(await lane.prompt("And what about Kyoto?", undefined, context));
  assert.ok(says(sent[0], "Visitor: Question 50"));
  assert.ok(says(sent[0], "You: Answer 50 a"));
  assert.ok(says(sent[0], "\"Question 59\""));
});

void test("the works looked up before can still be asked about", async (t) => {
  const { sent, fetch } = scriptedProvider([{ text: "The answer." }]);
  const lookedUp = { role: "toolResult" as const, toolCallId: "old", toolName: "resolve_anime", isError: false, timestamp: 0, content: [],
    details: { outcome: "resolved", match: { bangumi_id: "1", title: "Sound! Euphonium" }, executedFacts: { retainedEntity: "Hibike Euphonium" } } };
  const { lane } = await reopened(t, [lookedUp, ...storedConversation(240_000)], await platformModels(fetch));
  getOrThrow(await lane.prompt("And that first one?", undefined, context));
  assert.ok(says(sent[0], "Current anime: 「Sound! Euphonium」 (1)"));
  assert.ok(says(sent[0], "earlier resolve_anime call: 「Hibike Euphonium」"));
});

void test("the visitor still sees every message", async (t) => {
  const { fetch } = scriptedProvider([{ text: "The answer." }]);
  const { lane, session } = await reopened(t, storedConversation(240_000), await platformModels(fetch));
  getOrThrow(await lane.prompt("And what about Kyoto?", undefined, context));
  const { messages } = await readHistoryStorage(session, { offset: 0, limit: 1_000 }, context);
  assert.deepEqual(messages.filter((message) => message.role === "user").map((message) => message.content),
    [...Array.from({ length: 60 }, (_, turn) => `Question ${String(turn)}`), "And what about Kyoto?"]);
});

void test("a member's own model keeps its context and its own summary", async (t) => {
  const { sent, fetch } = scriptedProvider([{ text: "A summary of the history." }, { text: "A summary of the cut turn." }, { text: "The answer." }]);
  const { lane } = await reopened(t, storedConversation(120_000), await memberModels(fetch));
  getOrThrow(await lane.prompt("And what about Kyoto?", undefined, context));
  assert.equal(sent.length, 3);
  assert.ok(says(sent[2], "A summary of the history."));
  assert.deepEqual(Object.values(BYOK_DIALECTS).map((dialect) => dialect.contextWindow), [128_000, 200_000, 1_048_576]);
});
