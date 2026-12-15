import assert from "node:assert/strict";
import { test } from "node:test";
import { KeyLiterals } from "../src/agent/egress/key-literals.ts";
import { REDACTED } from "../src/agent/egress/secret-scrub.ts";
const BOUND_KEY = "x1x1-x1x1-x1x1-x1x1";
const SHAPED_KEY = "sk-proj-0Aa0Aa0Aa0Aa0Aa0Aa0Aa0Aa";
const literals = new KeyLiterals([BOUND_KEY]);

function reflectedCredentialFields() {
  return {
    provider: `openai:${SHAPED_KEY}:${BOUND_KEY}`,
    base_url: `https://api.openai.com/v1/${BOUND_KEY}?key=opaque-token`,
    url: `https://${BOUND_KEY}@api.openai.com/v1`, uri: "https://example.com/?token=opaque-token",
    endpoint: `${BOUND_KEY}/endpoint`, urlNumber: 42, baseUrl: { nested: `keeps ${BOUND_KEY}` },
    headers: [{ headerName: `x-token-${BOUND_KEY}`, value: BOUND_KEY }],
    tuple: ["token", "opaque"], mixed: [7, "plain"],
  };
}

function reflectedIdentityFields() {
  return { modelId: "gpt-4.1", operationId: "operation-1", other: `keeps ${BOUND_KEY}`,
    note: BOUND_KEY, count: 7, label: "Uji" };
}

function reflectedSubject() {
  return { ...reflectedCredentialFields(), ...reflectedIdentityFields() };
}

function assertReflectedCredentials(redacted: Record<string, unknown>): void {
  assert.equal(redacted.provider, `openai:${REDACTED}:${REDACTED}`);
  assert.equal(redacted.base_url, `https://api.openai.com/v1/${REDACTED}?key=${REDACTED}`);
  assert.equal(redacted.url, `https://${REDACTED}@api.openai.com/v1`);
  assert.equal(redacted.uri, `https://example.com/?token=${REDACTED}`);
  assert.equal(redacted.endpoint, `${REDACTED}/endpoint`);
}

function assertReflectedNested(redacted: Record<string, unknown>): void {
  assert.equal(redacted.urlNumber, 42);
  assert.deepEqual(redacted.baseUrl, { nested: `keeps ${REDACTED}` });
  assert.equal(redacted.modelId, "gpt-4.1");
  assert.equal(redacted.operationId, "operation-1");
  assert.equal(redacted.other, `keeps ${REDACTED}`);
  assert.equal(redacted.note, REDACTED);
}

function assertReflectedPlain(redacted: Record<string, unknown>): void {
  assert.equal(redacted.count, 7);
  assert.equal(redacted.label, "Uji");
  assert.deepEqual(redacted.headers, [{ headerName: `x-token-${REDACTED}`, value: REDACTED }]);
  assert.deepEqual(redacted.tuple, ["token", REDACTED]);
  assert.deepEqual(redacted.mixed, [7, "plain"]);
}

void test("reflected values redact credential fields and bound literals while keeping non-sensitive values", () => {
  const redacted = literals.reflectedValue(reflectedSubject()) as Record<string, unknown>;
  assertReflectedCredentials(redacted);
  assertReflectedNested(redacted);
  assertReflectedPlain(redacted);
});
