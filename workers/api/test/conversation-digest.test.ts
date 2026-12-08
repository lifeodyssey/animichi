import assert from "node:assert/strict";
import test from "node:test";
import type { AgentMessage, JsonValue } from "@earendil-works/pi-agent-core";
import { conversationDigest } from "../src/agent/host/conversation-digest.ts";
import { storedAnswer } from "./long-conversation.ts";

// SUT: the text the model reads in place of the messages a compaction dropped.
const asked = (content: string): AgentMessage => ({ role: "user", content, timestamp: 0 });
const result = (toolName: string, text: string, rest: { isError?: boolean; details?: JsonValue } = {}): AgentMessage =>
  ({ role: "toolResult", toolCallId: "call", toolName, content: [{ type: "text", text }], isError: false, timestamp: 0, ...rest });
const calling: AgentMessage = { ...storedAnswer("Let me look.", 0) as Extract<AgentMessage, { role: "assistant" }>,
  content: [{ type: "text", text: "Let me look." }, { type: "toolCall", id: "call", name: "search_bangumi", arguments: {} }] };
const spoken = (digest: string) => digest.split("\n").slice(1);

void test("it says what the visitor asked and how each question was answered, in order", () => {
  const closure = { intent: "general_qa", success: true, message: "Still syncing.", data: {} };
  const digest = conversationDigest([asked("First?"), storedAnswer("Prose.", 0), asked("Second?"), result("respond", "Submitted."),
    asked("Third?"), result("search_bangumi", "{}", { details: { closure } })], [asked("Now?")]);
  assert.deepEqual(spoken(digest), ["Visitor: First?", "You: Prose.", "Visitor: Second?", "You: Submitted.", "Visitor: Third?", "You: Still syncing."]);
});

void test("it leaves out what the visitor never read", () => {
  const digest = conversationDigest([calling, result("search_bangumi", "{\"rows\":[]}"), result("web_search", "A page."), result("respond", "Refused.", { isError: true })], [asked("Now?")]);
  assert.deepEqual(spoken(digest), []);
});

void test("it keeps the newest forty lines, each at most 400 bytes", () => {
  const digest = conversationDigest(Array.from({ length: 60 }, (_, index) => asked(`${String(index)} ${"京".repeat(4_000)}`)), [asked("Now?")]);
  assert.equal(spoken(digest).length, 40);
  assert.match(spoken(digest)[0] ?? "", /^Visitor: 20 京/);
  assert.ok(spoken(digest).every((line) => new TextEncoder().encode(line).length <= 400));
});

void test("the digest of a later compaction goes on from the one before", () => {
  const first = conversationDigest([asked("First?"), storedAnswer("One.", 0)], [asked("Second?")]);
  const second = conversationDigest([asked("Second?"), storedAnswer("Two.", 0)], [asked("Third?")], first);
  assert.deepEqual(spoken(second), ["Visitor: First?", "You: One.", "Visitor: Second?", "You: Two."]);
});

void test("a question dropped before it is answered is kept whole", () => {
  const question = "京都".repeat(2_000);
  const digest = conversationDigest([asked("First?"), asked(question)], [calling, result("search_bangumi", "{}")]);
  assert.equal(spoken(digest).at(-1), `The visitor is waiting for the answer to: ${question}`);
});

void test("a question answered since is no longer said to be waiting", () => {
  const first = conversationDigest([asked("First?")], [calling, result("search_bangumi", "{}")]);
  const second = conversationDigest([storedAnswer("One.", 0)], [asked("Second?")], first);
  assert.deepEqual(spoken(second), ["Visitor: First?", "You: One."]);
});

void test("a question still being answered is kept whole by a second compaction of its turn", () => {
  const question = "京都".repeat(2_000);
  const first = conversationDigest([asked(question)], [calling, result("search_bangumi", "{}")]);
  const second = conversationDigest([calling, result("search_bangumi", "{}")], [calling, result("plan_route", "{}")], first);
  assert.equal(spoken(second).at(-1), `The visitor is waiting for the answer to: ${question}`);
});

void test("a question whose answer is among the kept messages is not said to be waiting", () => {
  const digest = conversationDigest([asked("First?")], [calling, result("respond", "One.")]);
  assert.deepEqual(spoken(digest), ["Visitor: First?"]);
});
