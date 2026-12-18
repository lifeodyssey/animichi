import assert from "node:assert/strict";
import test from "node:test";
import { runStatusOf, withAdmissionReason } from "../src/agent/views/history-record.ts";
import { publicFailureReason } from "../src/agent/views/failure-reason.ts";

// SUT: the production status mapping and admission-reason enrichment the
// history read applies to both its singular run and its per-run list
// (history.ts). No wrapper exists beside them, so these are the live paths.

const RUN_ID = "01992000-0000-7000-8000-000000000141";

void test("only a completed result succeeds; every other terminal status fails with the native reason", () => {
  const base = { operationId: RUN_ID, kind: "run" as const, fromTipId: null, tipId: null, startedAt: 0, endedAt: 1 };
  assert.deepEqual(runStatusOf(RUN_ID, { ...base, status: "completed" }), { run_id: RUN_ID, status: "succeeded" });
  assert.deepEqual(runStatusOf(RUN_ID, { ...base, status: "aborted" }), { run_id: RUN_ID, status: "failed", reason: "cancelled" });
  assert.deepEqual(runStatusOf(RUN_ID, { ...base, status: "failed" }), { run_id: RUN_ID, status: "failed", reason: "internal_error" });
});

void test("an operation without a terminal result is still running", () => {
  assert.deepEqual(runStatusOf(RUN_ID, undefined), { run_id: RUN_ID, status: "running" });
});

function deadlineReasons() {
  const reason = publicFailureReason("deadline_exceeded");
  assert.equal(reason, "deadline_exceeded");
  return new Map([[RUN_ID, reason]]);
}

void test("a deadline kill keeps the business reason the contract already publishes", () => {
  const failed = { run_id: RUN_ID, status: "failed" as const, reason: "cancelled" as const };
  assert.deepEqual(withAdmissionReason(failed, deadlineReasons()), { run_id: RUN_ID, status: "failed", reason: "deadline_exceeded" });
});

void test("a business reason outside the published vocabulary never reaches the browser", () => {
  const failed = { run_id: RUN_ID, status: "failed" as const, reason: "cancelled" as const };
  assert.equal(publicFailureReason("quota_exhausted"), undefined);
  assert.deepEqual(withAdmissionReason(failed, new Map()), failed, "no recorded public reason, no enrichment");
});

void test("only a failed run carries the business reason", () => {
  const reasons = deadlineReasons();
  assert.deepEqual(withAdmissionReason({ run_id: RUN_ID, status: "succeeded" }, reasons), { run_id: RUN_ID, status: "succeeded" });
  assert.deepEqual(withAdmissionReason({ run_id: RUN_ID, status: "running" }, reasons), { run_id: RUN_ID, status: "running" });
});
