import assert from "node:assert/strict";
import test from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { branchTip, insertEntry, laneState, operationResult, setValue } from "@earendil-works/pi-agent-core/harness/session";
import { fixture, harnessFor } from "../../../packages/agent/test/native-tool-fixture.ts";
import { resolveAnime } from "@animichi/agent/tools";
import { readHistoryStorage } from "../src/agent/views/history.ts";
import { DoubledStorage } from "./doubles/history-storage.ts";

async function runningOperation() {
  const paused = Promise.withResolvers<boolean>();
  const release = Promise.withResolvers<boolean>();
  const resources = await fixture(() => Promise.resolve(Response.json({ outcome: "not_found", reason: "anime_not_found" })));
  const { harness } = await harnessFor(resources.toolContext, [
    fauxAssistantMessage([fauxText("Looking it up"), fauxToolCall("resolve_anime", { title: "Find it" })], { stopReason: "toolUse" }),
    async () => { paused.resolve(true); await release.promise; return fauxAssistantMessage("Finished"); },
  ], [resolveAnime]);
  const lane = await harness.lane("main", context);
  await lane.accept({ kind: "prompt", prompt: "Find it", operationId: "race-operation" }, context);
  const drive = lane.drive({ operationId: "race-operation" }, context);
  await paused.promise;
  return { session: resources.session, finish: async () => { release.resolve(true); await drive; }, close: async () => { release.resolve(true); await drive; await harness.close(context); } };
}

void test("history retains operation identity when terminal commits after result enumeration", async (t) => {
  const run = await runningOperation();
  t.after(run.close);
  const scan = run.session.scanValues.bind(run.session);
  run.session.scanValues = async (key, ctx) => {
    const rows = await scan(key, ctx);
    if (key.namespace === "pi.result") await run.finish();
    return rows;
  };
  const history = await readHistoryStorage(run.session, { offset: 0, limit: 100 }, context);
  assert.equal(history.run?.status, "succeeded");
  assert.ok(history.messages.some((message) => message.role === "assistant"));
  assert.ok(history.messages.every((message) => message.operation_id === "race-operation"));
});

void test("history identifies a captured prefix when the operation finishes before metadata is read", async (t) => {
  const run = await runningOperation();
  t.after(run.close);
  const scan = run.session.scanBranch.bind(run.session);
  run.session.scanBranch = async (query, ctx) => {
    const entries = await scan(query, ctx);
    await run.finish();
    return entries;
  };
  const history = await readHistoryStorage(run.session, { offset: 0, limit: 100 }, context);
  assert.equal(history.run?.status, "succeeded");
  assert.ok(history.messages.some((message) => message.role === "assistant"));
  assert.ok(history.messages.every((message) => message.content !== "Finished"));
  assert.ok(history.messages.every((message) => message.operation_id === "race-operation"));
});

void test("a later sibling branch result cannot claim messages on the displayed branch", async (t) => {
  const run = await runningOperation();
  t.after(run.close);
  await run.finish();
  const tip = (await run.session.getValue(branchTip("main"), context))?.value;
  assert.ok(tip);
  const sibling = await run.session.createBranch("sibling", tip, context);
  const entryId = await sibling.appendMessage(fauxAssistantMessage("Other branch"), context);
  await run.session.setValue(operationResult("sibling-operation"), {
    operationId: "sibling-operation", kind: "run", status: "completed", fromTipId: null,
    tipId: entryId, startedAt: 0, endedAt: 0,
  }, context);
  const history = await readHistoryStorage(run.session, { offset: 0, limit: 100 }, context);
  assert.ok(history.messages.every((message) => message.operation_id === "race-operation"));
  assert.ok(history.messages.every((message) => message.content !== "Other branch"));
  assert.deepEqual(history.runs, [{ run_id: "race-operation", status: "succeeded" }]);
});

void test("runs completed during the read remain attributable after main advances twice", async () => {
  const storage = new DoubledStorage({ now: () => 0 });
  const scan = storage.scanValues.bind(storage);
  storage.scanValues = async (key, ctx) => {
    if (key.namespace === "pi.result") await finishTwoRuns(storage);
    return scan(key, ctx);
  };
  const history = await readHistoryStorage(storage, { offset: 0, limit: 100 }, context);
  assert.deepEqual(history.messages, [], "the transcript still uses the captured tip");
  assert.deepEqual(history.runs, [
    { run_id: "first", status: "succeeded" }, { run_id: "second", status: "succeeded" },
  ]);
});

async function finishTwoRuns(storage: DoubledStorage) {
  await finishRun(storage, "first", null, 1);
  await finishRun(storage, "second", "first-entry", 2);
}

async function finishRun(storage: DoubledStorage, operationId: string, fromTipId: string | null, startedAt: number) {
  const tipId = `${operationId}-entry`;
  await storage.commit([
    insertEntry({ id: tipId, parentId: fromTipId, type: "message", message: fauxAssistantMessage(operationId) }),
    setValue(branchTip("main"), tipId), setValue(laneState("main"), { currentOperationId: null, lastOperationId: operationId, inbox: [] }),
    setValue(operationResult(operationId), { operationId, kind: "run", status: "completed", fromTipId, tipId, startedAt, endedAt: startedAt + 1 }),
  ], context);
}
