import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { getOrThrow } from "@earendil-works/pi-agent-core";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { StorageBackedSession } from "@earendil-works/pi-agent-core/harness/session";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { createPilgrimageHarness } from "@animichi/agent/harness";
import { createCatalogClient } from "@animichi/agent/tools";
import { selectionEntryData } from "@animichi/agent/selection-entry";
import { readHistoryStorage } from "../src/agent/views/history.ts";
import { DoubledStorage } from "./doubles/history-storage.ts";

// SUT: `pending_clarification_id` — the one verdict every clarify card's
// interactivity reads. It is the branch projection's own answer, so a picked
// candidate clears it while a follow-up that never resolved the offer keeps
// it, however many turns later.

const META = { id: "clarify-session", createdAt: 0, storageVersion: 1 };
const CANDIDATES = [
  { bangumi_id: "1", title: "First", points_count: 1 },
  { bangumi_id: "2", title: "Second", points_count: 2 },
];

function clarifyTurn(message = "Which title?"): FauxResponseStep[] {
  return [
    fauxAssistantMessage(fauxToolCall("resolve_anime", { title: "Title" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("respond", { kind: "clarify", reason: "anime_ambiguity", message }), { stopReason: "toolUse" }),
  ];
}

function openSession(t: TestContext) {
  const storage = new DoubledStorage({ now: () => 0 });
  const session = new StorageBackedSession(META, storage);
  const toolContext = {
    session, branch: "main", locale: "en",
    catalog: createCatalogClient(() => Promise.resolve(Response.json({ outcome: "needs_disambiguation", reason: "anime_ambiguity", candidates: CANDIDATES }))),
    assertAuthorized: () => Promise.resolve(), reserveToolUsage: () => Promise.resolve(),
  };
  const drive = async (responses: FauxResponseStep[]) => {
    const provider = fauxProvider();
    provider.setResponses(responses);
    const models = createModels();
    models.setProvider(provider.provider);
    const { harness } = await createPilgrimageHarness({ session, models, model: provider.getModel(), toolContext }, context);
    t.after(() => harness.close(context));
    const lane = await harness.lane("main", context);
    getOrThrow(await lane.prompt("Question", undefined, context));
  };
  return { storage, session, drive };
}

async function pendingOf(storage: DoubledStorage) {
  return (await readHistoryStorage(storage, { offset: 0, limit: 100 }, context)).pending_clarification_id;
}

void test("an open clarification is published with its own id", async (t) => {
  const { storage, drive } = openSession(t);
  await drive(clarifyTurn());
  const pending = await pendingOf(storage);
  assert.equal(typeof pending, "number", "the open offer is the server's own pending clarification");
});

void test("a successful pick closes the offer for every reader after it", async (t) => {
  const { storage, session, drive } = openSession(t);
  await drive(clarifyTurn());
  const pending = await pendingOf(storage);
  assert.ok(typeof pending === "number");
  const branch = await session.branch("main", context);
  assert.ok(branch);
  await branch.appendCustomEntry("animichi.selection", selectionEntryData("pick-key", {
    request: { of: "candidates", candidateIds: ["1"], clarificationId: pending, locale: "en" },
    step: "plan_multi", status: "ok", clarificationId: pending, rows: [], omitted: [], currentAnime: null,
    response: { intent: "plan_multi", message: "Route.", status: "ok", data: {} },
  }), context);
  assert.equal(await pendingOf(storage), null, "the picked clarification is closed: no card may offer it again");
});

void test("a follow-up that never resolved the offer leaves it open", async (t) => {
  const { storage, drive } = openSession(t);
  await drive(clarifyTurn());
  await drive([fauxAssistantMessage("Some plain follow-up words.", { stopReason: "stop" })]);
  const pending = await pendingOf(storage);
  assert.equal(typeof pending, "number", "plain prose settles nothing: the offer is still the server's pending one");
});

void test("a session without any clarification publishes null, not an invention", async (t) => {
  const { storage, drive } = openSession(t);
  await drive([fauxAssistantMessage(fauxToolCall("respond", { kind: "qa", message: "Answer." }), { stopReason: "toolUse" })]);
  assert.equal(await pendingOf(storage), null);
});

void test("a malformed old selection record degrades the verdict to null instead of failing the read", async (t) => {
  /* A record written against an older shape may no longer satisfy the
   * selection schema; the transcript stays readable and every clarify card
   * falls back to read-only — the safe direction. */
  const { storage, session, drive } = openSession(t);
  await drive(clarifyTurn());
  const branch = await session.branch("main", context);
  assert.ok(branch);
  await branch.appendCustomEntry("animichi.selection", { requestKey: "old-pick", origin: "server", result: { step: 42, status: "ok" } }, context);
  const page = await readHistoryStorage(storage, { offset: 0, limit: 100 }, context);
  assert.equal(page.pending_clarification_id, null, "an unreadable verdict is no verdict: cards stay read-only");
  assert.ok(page.messages.length > 0, "the transcript itself survives the malformed record");
});
