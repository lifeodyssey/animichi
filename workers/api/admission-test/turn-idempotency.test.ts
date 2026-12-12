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
  TURN_IN_FLIGHT_CAUSES,
} from "@animichi/contract/turn-idempotency";
import { prepareModelAdmission } from "../src/agent/admission/admit-model-request.ts";
import { database, SESSION_ID, IDENTITY, NOW } from "./postgres.ts";

const MODEL_IDENTITY = { provider: "openai", modelId: "gpt-4.1", baseUrl: "https://api.openai.com/v1" } as const;

function admissionRequest(overrides: Record<string, unknown> = {}) {
  const base: { sessionId: string; identityId: string; payer: "anon"; clientMessageId: string; text: string; locale: "ja";
    modelIdentity: typeof MODEL_IDENTITY; origin?: { lat: number; lng: number } } = {
    sessionId: SESSION_ID, identityId: IDENTITY, payer: "anon", clientMessageId: "turn-key",
    text: "Find an anime place", locale: "ja", modelIdentity: MODEL_IDENTITY,
  };
  return { ...base, ...overrides } as typeof base;
}

const OPTIONS = { anonymousAllowance: 100, userAllowance: 100, now: NOW };

/** The digest of one request, computed from the DOCUMENTED field list in its documented order. */
function documentedDigest(request: ReturnType<typeof admissionRequest>): string {
  const fields = { payer: request.payer, text: request.text, modelIdentity: request.modelIdentity, locale: request.locale, origin: request.origin };
  const ordered = MODEL_DIGEST_FIELDS.map((field) => fields[field]);
  assert.deepEqual(ordered, [request.payer, request.text, request.modelIdentity, request.locale, request.origin]);
  return createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
}

void test("the persisted model digest is exactly the documented field list's hash", async () => {
  const request = admissionRequest();
  const prepared = await prepareModelAdmission(database, request, OPTIONS);
  assert.ok("id" in prepared);
  assert.equal(prepared.requestDigest, documentedDigest(request));
  const settled = { ...request, clientMessageId: "origin-key", origin: { lat: 35, lng: 139 } };
  await prepareModelAdmission(database, settled, OPTIONS);
  const row = await database.orm.public.AgentAdmission.where({ clientMessageId: "origin-key" }).first();
  assert.ok(row);
  assert.equal(row.requestDigest, documentedDigest(settled));
  assert.notEqual(row.requestDigest, prepared.requestDigest);
});

void test("reusing the key with a changed digest field is the documented conflict, per field", async () => {
  const prepared = await prepareModelAdmission(database, admissionRequest(), OPTIONS);
  assert.ok("id" in prepared);
  const variants = [
    { payer: "user" as const },
    { text: "A different intent" },
    { modelIdentity: { provider: "openai", modelId: "gpt-5", baseUrl: "https://api.openai.com/v1" } },
    { locale: "en" as const },
    { origin: { lat: 35, lng: 139 } },
  ];
  assert.equal(variants.length, MODEL_DIGEST_FIELDS.length);
  assert.match(TURN_IN_FLIGHT_CAUSES.conflict, /new key/);
  for (const variant of variants) {
    const outcome = await prepareModelAdmission(database, admissionRequest(variant), OPTIONS);
    assert.deepEqual(outcome, { kind: "conflict", operationId: null });
  }
  const replay = await prepareModelAdmission(database, admissionRequest(), OPTIONS);
  assert.equal(replay.kind, "pending");
  assert.match(TURN_IN_FLIGHT_CAUSES.blocked, /another turn/);
});

void test("model and selection turns share one key space: a selection row conflicts with a model key", async () => {
  assert.equal((await import("@animichi/contract/turn-idempotency")).TURN_ID_SCOPE.sharedAcrossKinds, true);
  await database.orm.public.AgentAdmission.create({ sessionId: SESSION_ID, identityId: IDENTITY, payer: "anon",
    clientMessageId: "shared-key", kind: "selection", requestDigest: "selection-digest",
    selectionRequest: { of: "points", pointIds: ["p"], origin: null, locale: "en" } });
  const outcome = await prepareModelAdmission(database, admissionRequest({ clientMessageId: "shared-key" }), OPTIONS);
  assert.deepEqual(outcome, { kind: "conflict", operationId: null });
});

void test("a same-key replay of a still-queued admission is pending with the same operation id", async () => {
  const prepared = await prepareModelAdmission(database, admissionRequest(), OPTIONS);
  assert.ok("id" in prepared);
  const replay = await prepareModelAdmission(database, admissionRequest(), OPTIONS);
  assert.equal(replay.kind, "pending");
  assert.equal(replay.operationId, prepared.operationId);
  assert.equal(MODEL_REPLAY_OUTCOMES.pending.status, 202);
});

void test("a same-key replay of an accepted or settled admission is the replayed outcome", async () => {
  const request = admissionRequest();
  const digest = documentedDigest(request);
  for (const [index, state] of (["accepted", "settled"] as const).entries()) {
    await database.orm.public.AgentAdmission.create({ sessionId: SESSION_ID, identityId: IDENTITY, payer: "anon",
      clientMessageId: `replay-${state}`, kind: "model", operationId: `op-${state}`, requestDigest: digest, state });
    const outcome = await prepareModelAdmission(database, { ...request, clientMessageId: `replay-${state}` }, OPTIONS);
    assert.equal(outcome.kind, "replayed");
    assert.equal(outcome.operationId, `op-${state}`);
    assert.equal(MODEL_REPLAY_OUTCOMES.replayed.status, 200);
    assert.ok(index < 2);
  }
});
