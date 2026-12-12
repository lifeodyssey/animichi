/**
 * SUT: the wire half of the published model-turn replay semantics
 * (`@animichi/contract/turn-idempotency`, issue #2001) — the 202 admission
 * body, the five void replay branches with their exact wire codes, and which
 * of them recompute `quota_resets_at` at replay time versus omitting `data`.
 *
 * test-type: unit.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  MODEL_REPLAY_OUTCOMES,
  SELECTION_REPLAY_OUTCOMES,
  VOID_REPLAY_FALLBACK,
  VOID_REPLAY_REASONS,
} from "@animichi/contract/turn-idempotency";
import { modelAdmissionResponse } from "../src/gateway/native-admission-response.ts";
import { selectionResponse } from "../src/agent/views/selection-response.ts";

const SESSION = "01992000-0000-7000-8000-000000001546";
const DAY_ONE = Date.parse("2026-09-10T12:00:00Z");
const DAY_TWO = Date.parse("2026-09-11T12:00:00Z");

interface WireError { error: { code: string; data?: { quota_resets_at?: string }; reason?: string } }

async function wireError(response: Response): Promise<WireError> {
  return await response.json<WireError>();
}

void test("a pending replay answers 202 with the same run and operation id", async () => {
  assert.equal(MODEL_REPLAY_OUTCOMES.pending.status, 202);
  const response = modelAdmissionResponse({ kind: "pending", operationId: "op-1" }, SESSION);
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { session_id: SESSION, run_id: "op-1", operation_id: "op-1", streaming: false });
});

void test("every documented void reason replays its documented wire code at 403", async () => {
  assert.equal(MODEL_REPLAY_OUTCOMES.void.status, 403);
  for (const [reason, branch] of Object.entries(VOID_REPLAY_REASONS)) {
    const response = modelAdmissionResponse({ kind: "rejected", operationId: "op-1", reason }, SESSION, DAY_ONE);
    assert.equal(response.status, 403, reason);
    const body = await wireError(response);
    assert.equal(body.error.code, branch.wireCode, `${reason} must emit ${branch.wireCode}, not its persisted name`);
  }
});

void test("the fallback void replay is operation_refused carrying the persisted reason and no data", async () => {
  for (const reason of ["unaccepted", "byok_credentials_lost", "some_future_reason"]) {
    const response = modelAdmissionResponse({ kind: "rejected", operationId: "op-1", reason }, SESSION, DAY_ONE);
    assert.equal(response.status, 403);
    const body = await wireError(response);
    assert.equal(body.error.code, VOID_REPLAY_FALLBACK.wireCode);
    assert.equal(body.error.reason, reason);
    assert.equal(body.error.data, undefined, `${reason} must omit data, as the contract documents`);
  }
});

void test("quota and signed-in budget refusals recompute quota_resets_at on replay", async () => {
  const resetting = Object.entries(VOID_REPLAY_REASONS).filter(([, branch]) => branch.carriesQuotaResetsAt);
  for (const [reason] of resetting) {
    const first = await wireError(modelAdmissionResponse({ kind: "rejected", operationId: "op-1", reason }, SESSION, DAY_ONE));
    const second = await wireError(modelAdmissionResponse({ kind: "rejected", operationId: "op-1", reason }, SESSION, DAY_TWO));
    assert.equal(first.error.data?.quota_resets_at, "2026-09-11T00:00:00Z", `${reason} day one`);
    assert.equal(second.error.data?.quota_resets_at, "2026-09-12T00:00:00Z", `${reason} day two`);
  }
});

void test("anonymous budget refusals omit data on replay", async () => {
  const reason = "anonymous_budget_exhausted";
  assert.equal(VOID_REPLAY_REASONS[reason].carriesQuotaResetsAt, false);
  for (const time of [DAY_ONE, DAY_TWO]) {
    const body = await wireError(modelAdmissionResponse({ kind: "rejected", operationId: "op-1", reason }, SESSION, time));
    assert.equal(body.error.data, undefined);
  }
});

void test("the documented selection replay statuses map to the selection response shapes", async () => {
  assert.equal(SELECTION_REPLAY_OUTCOMES.void.status, 409);
  const refused = selectionResponse({ kind: "rejected", reason: "stale" }, SESSION);
  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), { error: { code: SELECTION_REPLAY_OUTCOMES.void.wireCode } });
  const pending = selectionResponse({ kind: "pending" }, SESSION);
  assert.equal(pending.status, 409);
  const body = await pending.json<{ error: { code: string } }>();
  assert.equal(body.error.code, SELECTION_REPLAY_OUTCOMES.pending.wireCode);
});
