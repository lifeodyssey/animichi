/**
 * SUT: the published `x-turn-id` model-turn semantics
 * (`@animichi/contract/turn-idempotency`, issue #2001) against the live
 * admission implementation — the digest the contract documents, the per-field
 * conflicts, the cross-kind key space, and the pending/accepted/settled
 * replay outcomes. The expected digest is computed HERE from the documented
 * field list, not by re-reading the production serializer, so dropping a
 * field from the production digest turns this file red.
 *
 * test-type: integration (database).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import {
  MODEL_DIGEST_FIELDS,
  MODEL_REPLAY_OUTCOMES,
  TURN_ID_SCOPE,
  VOID_REPLAY_REASONS,
} from "@animichi/contract/turn-idempotency";
import { prepareModelAdmission } from "../src/agent/admission/admit-model-request.ts";
import { requestDigest } from "../src/agent/admission/request-intent.ts";
import type { ModelAdmissionRequest } from "../src/agent/admission/types.ts";
import { database, pool, SESSION_ID, IDENTITY, NOW } from "./postgres.ts";

const MODEL_IDENTITY = { provider: "openai-compatible", modelId: "fixture-model", baseUrl: "https://model.invalid/v1" };
const REQUEST: ModelAdmissionRequest = {
  sessionId: SESSION_ID, identityId: IDENTITY, payer: "anon", clientMessageId: "turn-key",
  text: "Find an anime place", locale: "ja", modelIdentity: MODEL_IDENTITY,
};

const OPTIONS = { anonymousAllowance: 100, userAllowance: 100, now: NOW };

/** The digest of one request, computed from the DOCUMENTED field list in its documented order. */
function documentedDigest(request: ModelAdmissionRequest): string {
  const fields = { payer: request.payer, text: request.text, modelIdentity: request.modelIdentity, locale: request.locale, origin: request.origin };
  const ordered = MODEL_DIGEST_FIELDS.map((field) => fields[field]);
  assert.deepEqual(ordered, [request.payer, request.text, request.modelIdentity, request.locale, request.origin]);
  return createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
}

void test("the persisted model digest is exactly the documented field list's hash", async () => {
  const prepared = await prepareModelAdmission(database, REQUEST, OPTIONS);
  assert.ok("id" in prepared);
  assert.equal(prepared.requestDigest, documentedDigest(REQUEST));
  const withOrigin = { ...REQUEST, origin: { lat: 35, lng: 139 } };
  assert.equal(await requestDigest(withOrigin), documentedDigest(withOrigin));
  assert.notEqual(await requestDigest(withOrigin), prepared.requestDigest);
});

void test("reusing the key with a changed digest field is the documented conflict, per field", async () => {
  const prepared = await prepareModelAdmission(database, REQUEST, OPTIONS);
  assert.ok("id" in prepared);
  const variants = [
    { payer: "user" },
    { text: "A different intent" },
    { modelIdentity: { ...MODEL_IDENTITY, modelId: "another-fixture-model" } },
    { locale: "en" },
    { origin: { lat: 35, lng: 139 } },
  ] satisfies Partial<ModelAdmissionRequest>[];
  assert.equal(variants.length, MODEL_DIGEST_FIELDS.length);
  for (const variant of variants) {
    const outcome = await prepareModelAdmission(database, { ...REQUEST, ...variant }, OPTIONS);
    assert.deepEqual(outcome, { kind: "conflict", operationId: null });
  }
});

void test("a different key in the same session is blocked while a model turn is unfinished", async () => {
  const prepared = await prepareModelAdmission(database, REQUEST, OPTIONS);
  assert.ok("id" in prepared);
  const blocked = await prepareModelAdmission(database, { ...REQUEST, clientMessageId: "another-key" }, OPTIONS);
  assert.deepEqual(blocked, { kind: "blocked", operationId: null });
});

void test("another session can use the same key independently", async (t) => {
  const sessionId = "01992000-0000-7000-8000-000000000047";
  t.after(() => pool.query("DELETE FROM sessions WHERE id = $1", [sessionId]));
  assert.equal(TURN_ID_SCOPE.scopedPerSession, true);
  await database.orm.public.PiSession.create({ id: sessionId, metadata: { id: sessionId, createdAt: NOW, storageVersion: 1 } });
  const first = await prepareModelAdmission(database, REQUEST, OPTIONS);
  const second = await prepareModelAdmission(database, { ...REQUEST, sessionId }, OPTIONS);
  assert.ok("id" in first && "id" in second);
  assert.notEqual(second.operationId, first.operationId);
});

void test("model and selection turns share one key space: a selection row conflicts with a model key", async () => {
  assert.equal(TURN_ID_SCOPE.sharedAcrossKinds, true);
  await database.orm.public.AgentAdmission.create({ sessionId: SESSION_ID, identityId: IDENTITY, payer: "anon",
    clientMessageId: "shared-key", kind: "selection", requestDigest: "selection-digest",
    selectionRequest: { of: "points", pointIds: ["p"], origin: null, locale: "en" } });
  const outcome = await prepareModelAdmission(database, { ...REQUEST, clientMessageId: "shared-key" }, OPTIONS);
  assert.deepEqual(outcome, { kind: "conflict", operationId: null });
});

void test("a same-key replay of a still-queued admission is pending with the same operation id", async () => {
  const prepared = await prepareModelAdmission(database, REQUEST, OPTIONS);
  assert.ok("id" in prepared);
  const replay = await prepareModelAdmission(database, REQUEST, OPTIONS);
  assert.equal(replay.kind, "pending");
  assert.equal(replay.operationId, prepared.operationId);
  assert.equal(MODEL_REPLAY_OUTCOMES.pending.status, 202);
});

void test("a void model admission preserves its refusal reason on replay", async () => {
  const digest = documentedDigest(REQUEST);
  for (const rejectionReason of [...Object.keys(VOID_REPLAY_REASONS), "other-refusal", null]) {
    const clientMessageId = `refused-${rejectionReason ?? "null"}`;
    const operationId = `op-${clientMessageId}`;
    await database.orm.public.AgentAdmission.create({ sessionId: SESSION_ID, identityId: IDENTITY, payer: "anon",
      clientMessageId, kind: "model", operationId, requestDigest: digest, state: "void", rejectionReason });
    const replay = await prepareModelAdmission(database, { ...REQUEST, clientMessageId }, OPTIONS);
    assert.deepEqual(replay, { kind: "rejected", operationId, reason: rejectionReason ?? "unaccepted" });
  }
});

void test("a same-key replay of an accepted or settled admission is the replayed outcome", async () => {
  const digest = documentedDigest(REQUEST);
  for (const state of ["accepted", "settled"] as const) {
    await database.orm.public.AgentAdmission.create({ sessionId: SESSION_ID, identityId: IDENTITY, payer: "anon",
      clientMessageId: `replay-${state}`, kind: "model", operationId: `op-${state}`, requestDigest: digest, state });
    const outcome = await prepareModelAdmission(database, { ...REQUEST, clientMessageId: `replay-${state}` }, OPTIONS);
    assert.deepEqual(outcome, { kind: "replayed", operationId: `op-${state}` });
  }
});
