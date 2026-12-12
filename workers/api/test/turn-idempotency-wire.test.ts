/**
 * SUT: the published `x-turn-id` header normalization and wire refusal shapes
 * (`@animichi/contract/turn-idempotency`, issue #2001) against the live
 * gateway submission and response composition. The contract module is the
 * machine-readable copy; every assertion here reads its constants rather
 * than repeating the numbers, so a documented rule the implementation does
 * not keep turns red.
 *
 * test-type: unit.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  OWNERSHIP_REFUSAL,
  TURN_ID_HEADER,
  TURN_ID_MAX_CHARS,
  TURN_ID_NORMALIZATION,
  VOID_REPLAY_FALLBACK,
  VOID_REPLAY_REASONS,
} from "@animichi/contract/turn-idempotency";
import { neonAgentTurnTier, submissionOf } from "../src/gateway/agent-turn.ts";
import type { Env } from "../src/env.ts";
import { modelAdmissionResponse } from "../src/gateway/native-admission-response.ts";

const ANON = { userId: "anon_0123456789abcdef0123456789abcdef", userType: "anonymous" };
const SESSION = "01992000-0000-7000-8000-000000001546";
const BODY = JSON.stringify({ messages: [{ role: "user", parts: [{ type: "text", text: "秩父へ" }] }] });

function chatRequest(headers: Record<string, string> = {}): Request {
  return new Request("https://animichi.test/v1/chat", { method: "POST", body: BODY, headers });
}

void test("a padded key trims to the same key as its unpadded twin", async () => {
  assert.equal(TURN_ID_NORMALIZATION.trimmed, true);
  const padded = await submissionOf(chatRequest({ [TURN_ID_HEADER]: "  abc  " }), ANON, "ja");
  const bare = await submissionOf(chatRequest({ [TURN_ID_HEADER]: "abc" }), ANON, "ja");
  assert.equal(padded.clientMessageId, "abc");
  assert.equal(padded.clientMessageId, bare.clientMessageId);
});

void test("an absent or whitespace-only key mints a fresh UUID, so nothing can replay", async () => {
  assert.equal(TURN_ID_NORMALIZATION.blankCountsAsAbsent, true);
  const headerCases: Record<string, string>[] = [{ [TURN_ID_HEADER]: "   " }, { [TURN_ID_HEADER]: "" }, {}];
  for (const headers of headerCases) {
    const first = await submissionOf(chatRequest(headers), ANON, "ja");
    const retry = await submissionOf(chatRequest(headers), ANON, "ja");
    assert.match(first.clientMessageId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.notEqual(first.clientMessageId, retry.clientMessageId);
  }
});

void test("a key one character over the documented maximum is the documented 422 refusal", async () => {
  assert.equal(TURN_ID_NORMALIZATION.overlongRefusedStatus, 422);
  assert.deepEqual(TURN_ID_NORMALIZATION.overlongRefusedBody, { detail: "invalid JSON body" });
  const overlong = chatRequest({ [TURN_ID_HEADER]: "k".repeat(TURN_ID_MAX_CHARS + 1) });
  const response = await neonAgentTurnTier().chat({} as Env, overlong, ANON);
  assert.equal(response.status, TURN_ID_NORMALIZATION.overlongRefusedStatus);
  assert.deepEqual(await response.json(), TURN_ID_NORMALIZATION.overlongRefusedBody);
  const accepted = await submissionOf(chatRequest({ [TURN_ID_HEADER]: "k".repeat(TURN_ID_MAX_CHARS) }), ANON, "ja");
  assert.equal(accepted.clientMessageId.length, TURN_ID_MAX_CHARS);
});

void test("the ownership refusal is the documented 404 conversation-not-found shape", async () => {
  const response = modelAdmissionResponse({ kind: "forbidden", operationId: null }, SESSION);
  assert.equal(response.status, OWNERSHIP_REFUSAL.status);
  assert.deepEqual(await response.json(), OWNERSHIP_REFUSAL.body);
});

void test("every documented void wire branch is a distinct refusal code the responses module emits", () => {
  const codes: string[] = Object.values(VOID_REPLAY_REASONS).map((branch) => branch.wireCode);
  codes.push(VOID_REPLAY_FALLBACK.wireCode);
  assert.equal(new Set(codes).size, 5);
  for (const branch of Object.values(VOID_REPLAY_REASONS)) {
    assert.match(branch.wireCode, /^(anon|user)_(quota|budget)_exhausted$/);
  }
  assert.equal(VOID_REPLAY_FALLBACK.wireCode, "operation_refused");
});
