/**
 * SUT: the published `x-turn-id` selection-turn semantics
 * (`@animichi/contract/turn-idempotency`, issue #2001) against the live
 * selection implementation — the documented digest fields, the cross-kind
 * shared key space, the settled/void/pending replay outcomes, and the
 * ownership refusal. The expected digest is computed HERE from the documented
 * field list, so dropping a field from the production digest turns red.
 *
 * test-type: integration (database).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { SelectionRequest } from "@animichi/agent/selection";
import { OWNERSHIP_REFUSAL, SELECTION_DIGEST_FIELDS, SELECTION_REPLAY_OUTCOMES } from "@animichi/contract/turn-idempotency";
import { submitSelection } from "../src/agent/selection/native-selection.ts";
import { selectionResponse } from "../src/agent/views/selection-response.ts";
import { persistSelectionIntent } from "../src/agent/selection/selection-intent.ts";
import { database, pool } from "./postgres.ts";
import { fixture } from "./harness.ts";

/** The digest of one selection submission, computed from the DOCUMENTED field list in its documented order. */
function documentedDigest(payer: string, selection: unknown): string {
  const fields = { payer, selection: SelectionRequest.parse(selection) };
  const ordered = SELECTION_DIGEST_FIELDS.map((field) => fields[field]);
  assert.deepEqual(ordered, [payer, SelectionRequest.parse(selection)]);
  return createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
}

void test("the persisted selection digest is exactly the documented field list's hash", async () => {
  const f = await fixture();
  const intent = await persistSelectionIntent(database, f.request);
  assert.ok("admission" in intent);
  assert.equal(intent.admission.requestDigest, documentedDigest(f.request.payer, f.request.selection));
  assert.equal(intent.admission.kind, "selection");
  await f.harness.close(context);
});

void test("a changed payer or selection conflicts with the existing selection key", async (t) => {
  const f = await fixture();
  t.after(() => f.harness.close(context));
  assert.equal((await persistSelectionIntent(database, f.request)).kind, "created");
  assert.deepEqual(await persistSelectionIntent(database, { ...f.request, payer: "user" }), { kind: "conflict" });
  const selection = { ...f.request.selection, locale: "ja" as const };
  assert.deepEqual(await persistSelectionIntent(database, { ...f.request, selection }), { kind: "conflict" });
});

void test("a settled selection replays its committed result without a second catalog call", async () => {
  const f = await fixture();
  const first = await submitSelection(database, f.lane, context, f.request, f.catalog);
  assert.equal(first.kind, "settled");
  const replay = await submitSelection(database, f.lane, context, f.request, f.catalog);
  assert.deepEqual(replay, first);
  const response = selectionResponse(replay, f.request.sessionId);
  assert.equal(response.status, SELECTION_REPLAY_OUTCOMES.settled.status);
  assert.equal(response.headers.get("content-type"), SELECTION_REPLAY_OUTCOMES.settled.contentType);
  assert.match(await response.text(), /data: \[DONE\]/);
  assert.equal(f.calls.length, 1, "a same-key replay must not reach the catalog again");
  await f.harness.close(context);
});

void test("a void selection replays its refusal, never re-executing", async () => {
  const f = await fixture();
  const request = { ...f.request, selection: { ...f.request.selection, clarificationId: f.request.selection.clarificationId + 1 } };
  const first = await submitSelection(database, f.lane, context, request, f.catalog);
  assert.equal(first.kind, "rejected");
  assert.equal(SELECTION_REPLAY_OUTCOMES.void.wireCode, "selection_refused");
  const replay = await submitSelection(database, f.lane, context, request, f.catalog);
  assert.deepEqual(replay, first);
  assert.equal(f.calls.length, 0);
  await f.harness.close(context);
});

void test("a still-unfinished selection replays as pending while the native lane is busy", async (t) => {
  const f = await fixture();
  t.after(() => f.harness.close(context));
  assert.equal((await persistSelectionIntent(database, f.request)).kind, "created");
  const accepted = await f.lane.accept({ kind: "prompt", prompt: "Another turn", operationId: "active-operation" }, context);
  assert.equal(accepted.ok, true);
  const replay = await submitSelection(database, f.lane, context, f.request, f.catalog);
  assert.deepEqual(replay, { kind: "pending" });
  assert.equal(f.calls.length, 0);
  const response = selectionResponse(replay, f.request.sessionId);
  assert.equal(response.status, SELECTION_REPLAY_OUTCOMES.pending.status);
  const { error } = await response.json<{ error: { code: string; message: string } }>();
  assert.equal(error.code, SELECTION_REPLAY_OUTCOMES.pending.wireCode);
  assert.ok(error.message.trim());
});

void test("a selection key reused as a model turn conflicts across the shared key space", async () => {
  const f = await fixture();
  await submitSelection(database, f.lane, context, f.request, f.catalog);
  await database.orm.public.AgentAdmission.create({ sessionId: f.request.sessionId, identityId: f.request.identityId, payer: "anon",
    clientMessageId: "model-twin", kind: "model", operationId: "model-op", requestDigest: "model-digest" });
  const replay = await submitSelection(database, f.lane, context, { ...f.request, clientMessageId: "model-twin" }, f.catalog);
  assert.equal(replay.kind, "conflict");
  await f.harness.close(context);
});

void test("missing and foreign sessions return the same ownership refusal for selection", async (t) => {
  const f = await fixture();
  t.after(() => f.harness.close(context));
  const missingSessionId = "01992000-0000-7000-8000-000000000099";
  await pool.query("UPDATE sessions SET user_id = 'other-owner' WHERE id = $1", [f.request.sessionId]);
  for (const sessionId of [missingSessionId, f.request.sessionId]) {
    const outcome = await submitSelection(database, f.lane, context, { ...f.request, sessionId }, f.catalog);
    assert.equal(outcome.kind, "forbidden");
    const response = selectionResponse(outcome, sessionId);
    assert.equal(response.status, OWNERSHIP_REFUSAL.status);
    assert.deepEqual(await response.json(), OWNERSHIP_REFUSAL.body);
  }
  assert.equal(f.calls.length, 0);
});
