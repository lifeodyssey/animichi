import assert from "node:assert/strict";
import test from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { branchTip, insertEntry, laneState, operationResult, setValue } from "@earendil-works/pi-agent-core/harness/session";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { readHistoryStorage } from "../src/agent/views/history.ts";
import { DoubledStorage } from "./doubles/history-storage.ts";

void test("readHistoryStorage launches independent reads in parallel and skips redundant operationResult lookup", async () => {
  const storage = new DoubledStorage({ now: () => 0 });
  await storage.commit([
    insertEntry({ id: "e1", parentId: null, type: "message", message: fauxAssistantMessage("Hello") }),
    setValue(branchTip("main"), "e1"),
    setValue(laneState("main"), { currentOperationId: null, lastOperationId: "op-1", inbox: [] }),
    setValue(operationResult("op-1"), {
      operationId: "op-1", kind: "run", status: "completed", fromTipId: null, tipId: "e1", startedAt: 1, endedAt: 2,
    }),
  ], context);

  const started = new Set<string>();
  const gate = Promise.withResolvers<boolean>();
  const resultReads: string[] = [];
  const originalGet = storage.getValue.bind(storage);
  const originalUsage = storage.scanUsage.bind(storage);

  storage.getValue = async (key, ctx) => {
    if (key.namespace === "pi.result") resultReads.push(key.key);
    if (key.namespace === "pi.branch.tip" || key.namespace === "pi.lane.state") {
      started.add(key.namespace);
      if (started.size === 3) gate.resolve(true);
      await gate.promise;
    }
    return originalGet(key, ctx);
  };
  storage.scanUsage = async (query, ctx) => {
    started.add("scanUsage");
    if (started.size === 3) gate.resolve(true);
    await gate.promise;
    return originalUsage(query, ctx);
  };
  let admissionsCalled = false;
  const readAdmissions = () => {
    admissionsCalled = true;
    return Promise.resolve([]);
  };

  const history = await readHistoryStorage(storage, { offset: 0, limit: 20 }, context, readAdmissions);
  assert.equal(started.size, 3, "branchTip, laneState, and scanUsage all start before any resolves");
  assert.equal(admissionsCalled, true, "admission metadata is read once after operation scan");
  assert.deepEqual(resultReads, [], "completed operation result is reused from operations.results without a redundant getValue");
  assert.deepEqual(history.run, { run_id: "op-1", status: "succeeded" });
});
