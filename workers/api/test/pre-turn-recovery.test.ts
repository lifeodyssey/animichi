import assert from "node:assert/strict";
import test from "node:test";
import { recoverBeforeModelTurn, recoverBeforeSelection } from "../src/agent/host/pre-turn-recovery.ts";

void test("recoverBeforeModelTurn runs all three scans in parallel and avoids duplicate selection scan when clean", async () => {
  const started = new Set<string>();
  const gate = Promise.withResolvers<boolean>();
  const counts = { selections: 0, admissions: 0, unsettled: 0 };
  const mark = async (name: keyof typeof counts) => {
    counts[name] += 1;
    started.add(name);
    if (started.size === 3) gate.resolve(true);
    await gate.promise;
    return [] as string[];
  };

  const result = await recoverBeforeModelTurn({
    scanSelections: () => mark("selections"),
    scanAdmissions: () => mark("admissions"),
    scanUnsettled: () => mark("unsettled"),
    reconcileSelection: () => Promise.resolve(),
    reconcileAdmission: () => Promise.resolve(),
    settleOperation: () => Promise.resolve(),
  });

  assert.deepEqual(result, { blocked: false });
  assert.equal(started.size, 3, "all three scans start before any resolves");
  assert.deepEqual(counts, { selections: 1, admissions: 1, unsettled: 1 }, "no duplicate selection scan on clean session");
});

void test("recoverBeforeModelTurn reconciles pending selections, re-scans, and blocks if still pending", async () => {
  let selectionScans = 0;
  const reconciled: string[] = [];
  const admittedReconciles: string[] = [];

  const result = await recoverBeforeModelTurn({
    scanSelections: () => {
      selectionScans += 1;
      return Promise.resolve(["sel-1"]);
    },
    scanAdmissions: () => Promise.resolve(["adm-1"]),
    scanUnsettled: () => Promise.resolve(["op-1"]),
    reconcileSelection: (id) => { reconciled.push(id); return Promise.resolve(); },
    reconcileAdmission: (id) => { admittedReconciles.push(id); return Promise.resolve(); },
    settleOperation: () => Promise.resolve(),
  });

  assert.deepEqual(result, { blocked: true });
  assert.equal(selectionScans, 2, "re-scans selections only when pending items were reconciled");
  assert.deepEqual(reconciled, ["sel-1"]);
  assert.deepEqual(admittedReconciles, [], "blocked model turn does not reconcile admissions");
});

void test("recoverBeforeModelTurn re-scans unsettled operations after reconciling pending admissions", async () => {
  let unsettledScans = 0;
  const settled: string[] = [];

  const result = await recoverBeforeModelTurn({
    scanSelections: () => Promise.resolve([]),
    scanAdmissions: () => Promise.resolve(["adm-1"]),
    scanUnsettled: () => {
      unsettledScans += 1;
      return Promise.resolve(unsettledScans === 1 ? [] : ["op-from-adm-1"]);
    },
    reconcileSelection: () => Promise.resolve(),
    reconcileAdmission: () => Promise.resolve(),
    settleOperation: (id) => { settled.push(id); return Promise.resolve(); },
  });

  assert.deepEqual(result, { blocked: false });
  assert.equal(unsettledScans, 2, "re-scans unsettled after reconciling a model admission");
  assert.deepEqual(settled, ["op-from-adm-1"]);
});

void test("recoverBeforeSelection runs all three scans in parallel and avoids duplicate selection scan when clean", async () => {
  const started = new Set<string>();
  const gate = Promise.withResolvers<boolean>();
  const counts = { selections: 0, admissions: 0, unsettled: 0 };
  const mark = async (name: keyof typeof counts) => {
    counts[name] += 1;
    started.add(name);
    if (started.size === 3) gate.resolve(true);
    await gate.promise;
    return [] as string[];
  };

  await recoverBeforeSelection({
    scanSelections: () => mark("selections"),
    scanAdmissions: () => mark("admissions"),
    scanUnsettled: () => mark("unsettled"),
    reconcileSelection: () => Promise.resolve(),
    reconcileAdmission: () => Promise.resolve(),
    settleOperation: () => Promise.resolve(),
  });

  assert.equal(started.size, 3);
  assert.deepEqual(counts, { selections: 1, admissions: 1, unsettled: 1 });
});
