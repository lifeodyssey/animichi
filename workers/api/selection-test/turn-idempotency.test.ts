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
import { SELECTION_DIGEST_FIELDS, SELECTION_REPLAY_OUTCOMES } from "@animichi/contract/turn-idempotency";
import { createCatalogClient } from "@animichi/agent/tools";
import { submitSelection } from "../src/agent/selection/native-selection.ts";
import { persistSelectionIntent } from "../src/agent/selection/selection-intent.ts";
import { database } from "./postgres.ts";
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

void test("a settled selection replays its committed result without a second catalog call", async () => {
  const f = await fixture();
  const first = await submitSelection(database, f.lane, context, f.request, f.catalog);
  assert.equal(first.kind, "settled");
  assert.equal(SELECTION_REPLAY_OUTCOMES.settled.status, 200);
  const replay = await submitSelection(database, f.lane, context, f.request, f.catalog);
  assert.deepEqual(replay, first);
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

void test("a still-unfinished selection replays as pending, the third documented in-flight cause", async () => {
  const f = await fixture();
  const catalog = createCatalogClient(() => new Promise<Response>(() => undefined));
  const request = { ...f.request, selection: { of: "points" as const, pointIds: ["p1"], origin: null, locale: "en" }, clientMessageId: "slow-pick" };
  void submitSelection(database, f.lane, context, request, catalog);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const replay = await submitSelection(database, f.lane, context, request, f.catalog);
  assert.equal(replay.kind, "pending");
  assert.equal(SELECTION_REPLAY_OUTCOMES.pending.wireCode, "turn_in_flight");
  await f.harness.close(context);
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

void test("a selection in a session owned by another identity is forbidden, the documented 404", async () => {
  const f = await fixture();
  const outcome = await submitSelection(database, f.lane, context, { ...f.request, sessionId: "01992000-0000-7000-8000-000000000099" }, f.catalog);
  assert.equal(outcome.kind, "forbidden");
  await f.harness.close(context);
});
