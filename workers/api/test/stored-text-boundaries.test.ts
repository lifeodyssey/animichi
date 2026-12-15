import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { branchTip, insertEntry, setValue } from "@earendil-works/pi-agent-core/harness/session";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import { createPilgrimageHarness } from "@animichi/agent/harness";
import { createCatalogClient } from "@animichi/agent/tools";
import { readHistoryStorage } from "../src/agent/views/history.ts";
import { guardedStore, storedRecords, type GuardedStore } from "./doubles/guarded-store.ts";

// SUT: stored free text keeps ordinary words while bound keys and high-confidence credentials stay redacted.

const FIRST = "Find anime songs in key: C minor";
const SECOND = "Find anime songs in key: D minor";
const DISPLAY = "Find anime songs in key: [redacted] minor";
const LINK = "https://taginfo.openstreetmap.org/keys?key=tourism";
const COOKIE_JSON = '{"message":"Received Cookie: session=demo","status":200}';
const COOKIE_REDACTED = '{"message":"Received Cookie: [redacted]","status":200}';
const APOSTROPHE_CRLF = "Here's the Cookie: theme=light\r\nNext stop: Kyoto Museum";
const APOSTROPHE_LF = "Here's the Cookie: theme=light\nNext stop: Kyoto Museum";
const APOSTROPHE_CRLF_REDACTED = "Here's the Cookie: [redacted]\r\nNext stop: Kyoto Museum";
const APOSTROPHE_LF_REDACTED = "Here's the Cookie: [redacted]\nNext stop: Kyoto Museum";
const respond = (message: string) => fauxAssistantMessage(fauxToolCall("respond", { kind: "qa", message }), { stopReason: "toolUse" });
const failure = fauxAssistantMessage([], { stopReason: "error", errorMessage: "the model went away" });
const userEntry = (id: string, text: string) => insertEntry({ id, parentId: null, type: "message",
  message: { role: "user", content: text, timestamp: 0 } });

function capture(requests: string[], text: string): FauxResponseStep {
  return (promptContext) => {
    requests.push(JSON.stringify(promptContext.messages));
    return respond(text);
  };
}

function modelFixtures(responses: FauxResponseStep[]) {
  const provider = fauxProvider(), models = createModels();
  provider.setResponses(responses);
  models.setProvider(provider.provider);
  return { models, model: provider.getModel() };
}

async function guardedLane(t: TestContext, secrets: readonly string[], responses: FauxResponseStep[]) {
  const { store, session } = await guardedStore(secrets);
  const { models, model } = modelFixtures(responses);
  const { harness } = await createPilgrimageHarness({ session, models, model, toolContext: { session, branch: "main", locale: "en",
    catalog: createCatalogClient(() => Promise.resolve(Response.json({ outcome: "not_found", reason: "anime_not_found" }))),
    assertAuthorized: () => Promise.resolve(), reserveToolUsage: () => Promise.resolve() } }, context);
  t.after(() => harness.close(context));
  return { store, session, lane: await harness.lane("main", context) };
}

async function storedMessageText(store: GuardedStore, id: string): Promise<string> {
  const entries = await store.received.getEntries([id], context);
  const entry = entries.get(id);
  assert.ok(entry?.type === "message" && entry.message.role === "user");
  const content = entry.message.content;
  assert.ok(typeof content === "string");
  return content;
}

async function assertStoredAndShown(source: string, expected: string, id: string): Promise<void> {
  const { store, committed } = await guardedStore(["byok-standin"]);
  await committed.commit([userEntry(id, source), setValue(branchTip("main"), id)], context);
  assert.equal(await storedMessageText(store, id), expected);
  const read = await readHistoryStorage(committed, { offset: 0, limit: 5 }, context);
  assert.equal(read.messages[0]?.content, expected);
}

async function modelInputText(t: TestContext, source: string): Promise<string> {
  const requests: string[] = [];
  const { lane } = await guardedLane(t, ["byok-standin"], [capture(requests, "Noted.")]);
  await lane.prompt(source, undefined, context);
  return requests.join("");
}

const encoded = (text: string) => JSON.stringify(text).slice(1, -1);

function rowsOf(page: Awaited<ReturnType<typeof readHistoryStorage>>): string[] {
  return page.messages.map((message) => `${message.role}: ${message.content}`);
}

void test("bound unrelated key keeps music keys in model input across turns", async (t) => {
  const requests: string[] = [];
  const { lane } = await guardedLane(t, ["byok-standin"], [capture(requests, "C done"), capture(requests, "D done")]);
  await lane.prompt(FIRST, undefined, context);
  await lane.prompt(SECOND, undefined, context);
  const bodies = requests.join("\n");
  assert.equal(bodies.includes(FIRST), true);
  assert.equal(bodies.includes(SECOND), true);
  assert.equal(bodies.includes("key: [redacted] minor"), false);
});

void test("failed music key question then a different one keeps three rows", async (t) => {
  const { lane, session } = await guardedLane(t, ["byok-standin"], [failure, respond("D done")]);
  await lane.prompt(FIRST, undefined, context);
  await lane.prompt(SECOND, undefined, context);
  const page = await readHistoryStorage(session, { offset: 0, limit: 100 }, context);
  assert.deepEqual(rowsOf(page), [`user: ${DISPLAY}`, `user: ${DISPLAY}`, "assistant: D done"]);
});

void test("same sentence retry after failure still folds", async (t) => {
  const { lane, session } = await guardedLane(t, ["byok-standin"], [failure, respond("C done")]);
  await lane.prompt(FIRST, undefined, context);
  await lane.prompt(FIRST, undefined, context);
  const page = await readHistoryStorage(session, { offset: 0, limit: 100 }, context);
  assert.deepEqual(rowsOf(page), [`user: ${DISPLAY}`, "assistant: C done"]);
});

void test("displayed text retry after failure still folds", async (t) => {
  const { lane, session } = await guardedLane(t, ["byok-standin"], [failure, respond("D done")]);
  await lane.prompt(FIRST, undefined, context);
  await lane.prompt(DISPLAY, undefined, context);
  const page = await readHistoryStorage(session, { offset: 0, limit: 100 }, context);
  assert.deepEqual(rowsOf(page), [`user: ${DISPLAY}`, "assistant: D done"]);
});

void test("bound session stores public URL query unchanged", async (t) => {
  const { store, lane } = await guardedLane(t, ["byok-standin"], [respond("Noted.")]);
  await lane.prompt(LINK, undefined, context);
  assert.equal(storedRecords(store).includes(LINK), true);
});

void test("JSON cookie header keeps sibling fields in storage and history", async () => {
  const { committed } = await guardedStore(["byok-standin"]);
  await committed.commit([userEntry("cookie-json", COOKIE_JSON), setValue(branchTip("main"), "cookie-json")], context);
  const page = await readHistoryStorage(committed, { offset: 0, limit: 5 }, context);
  const content = page.messages[0]?.content;
  assert.equal(content, COOKIE_REDACTED);
  const parsed = JSON.parse(content) as { message: string; status: number };
  assert.equal(parsed.message, "Received Cookie: [redacted]");
  assert.equal(parsed.status, 200);
});

void test("word-internal apostrophe cookie keeps next line in model input", async (t) => {
  const crlf = await modelInputText(t, APOSTROPHE_CRLF);
  const lf = await modelInputText(t, APOSTROPHE_LF);
  assert.equal(crlf.includes(encoded(APOSTROPHE_CRLF_REDACTED)), true);
  assert.equal(lf.includes(encoded(APOSTROPHE_LF_REDACTED)), true);
});

void test("word-internal apostrophe cookie keeps next line in storage and history", async () => {
  await assertStoredAndShown(APOSTROPHE_CRLF, APOSTROPHE_CRLF_REDACTED, "apostrophe-crlf");
  await assertStoredAndShown(APOSTROPHE_LF, APOSTROPHE_LF_REDACTED, "apostrophe-lf");
});
