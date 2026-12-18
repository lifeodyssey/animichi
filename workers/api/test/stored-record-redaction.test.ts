import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import { KeyLiterals } from "../src/agent/egress/key-literals.ts";
import { redactEntry, redactMessage, redactValue } from "../src/agent/host/stored-record-redaction.ts";
import { guardedStore } from "./doubles/guarded-store.ts";

const BOUND_KEY = "x1x1-x1x1-x1x1-x1x1";
const UNBOUND_KEY = "y2y2-y2y2-y2y2-y2y2-y2y2";
const OPENAI_SHAPE = "sk-proj-0Aa0Aa0Aa0Aa0Aa0Aa0Aa0Aa";
const REDACTED = "[redacted]";
const literals = new KeyLiterals([BOUND_KEY]);

function storedText(payload: unknown): string {
  return JSON.stringify(payload);
}

function futureNamespacePayload() {
  return {
    credentials: { apiKey: BOUND_KEY, authorization: `Bearer ${UNBOUND_KEY}`, nested: { token: "opaque-session-token" } },
    provider: `openai echoed ${OPENAI_SHAPE}`,
    baseUrl: `https://api.openai.com/v1/${BOUND_KEY}?api_key=${UNBOUND_KEY}&auth_token=${UNBOUND_KEY}&client_secret=${UNBOUND_KEY}&format=json`,
    endpoints: [{ base_url: `https://${UNBOUND_KEY}@api.openai.com/v1` }],
    attributes: [{ name: `key-${BOUND_KEY}`, value: UNBOUND_KEY }],
    serialized: JSON.stringify({ token: UNBOUND_KEY }),
  };
}

function assertFutureNamespaceText(redacted: unknown): void {
  const text = storedText(redacted);
  assert.equal(text.includes(BOUND_KEY), false);
  assert.equal(text.includes(UNBOUND_KEY), false);
  assert.equal(text.includes(OPENAI_SHAPE), false);
  assert.equal(text.includes("opaque-session-token"), false);
  assert.equal(text.includes("Uji tea fields"), true);
}

function assertFutureNamespaceNested(redacted: unknown): void {
  const nested = (redacted as { credentials: { nested: { token: string } } }).credentials.nested;
  assert.equal(nested.token, REDACTED);
}

void test("an unknown namespace is deeply redacted rather than stored as committed", () => {
  const payload = { ...futureNamespacePayload(), ordinary: "Uji tea fields" };
  const redacted = redactValue("pi.future.namespace", payload, literals);
  assertFutureNamespaceText(redacted);
  assertFutureNamespaceNested(redacted);
});

void test("an unknown namespace committed without a bound key is still scrubbed by shape and field name", async () => {
  const { store, committed } = await guardedStore([]);
  await committed.commit([{ kind: "value", op: "set", namespace: "pi.future.namespace", key: "future",
    value: { token: UNBOUND_KEY, echo: OPENAI_SHAPE, ordinary: "Uji" } }], BACKGROUND_CONTEXT);
  const text = storedText(store.received.getCommitAttempts());

  assert.equal(text.includes(UNBOUND_KEY), false);
  assert.equal(text.includes(OPENAI_SHAPE), false);
  assert.equal(text.includes("Uji"), true);
});

function assertPendingNonRecordsRedacted(): void {
  assert.equal(redactValue("pi.pending.entry", null, literals), null);
  assert.deepEqual(redactEntry(null as never, literals), null);
  assert.deepEqual(redactEntry([`list ${BOUND_KEY}`] as never, literals), [`list ${REDACTED}`]);
  assert.deepEqual(redactValue("pi.pending.entry", {
    type: "message", payload: { role: "user", content: `hi ${BOUND_KEY}` },
  }, literals), { type: "message", payload: { role: "user", content: `hi ${REDACTED}` } });
}

function assertPendingVariantsRedacted(): void {
  assert.deepEqual(redactValue("pi.pending.entry", {
    type: "custom", payload: `hi ${BOUND_KEY}`,
  }, literals), { type: "custom", payload: `hi ${REDACTED}` });
  assert.deepEqual(redactMessage({ role: "assistant", content: `plain ${BOUND_KEY}`, errorMessage: `err ${BOUND_KEY}` }, literals),
    { role: "assistant", content: `plain ${REDACTED}`, errorMessage: `err ${REDACTED}` });
}

function assertResultAndStateRedacted(): void {
  assert.deepEqual(redactValue("pi.result", {
    error: { message: `bad ${BOUND_KEY}`, details: `detail ${BOUND_KEY}`, code: "E" },
  }, literals), { error: { message: `bad ${REDACTED}`, details: `detail ${REDACTED}`, code: "E" } });
  assert.deepEqual(redactValue("pi.op.state", {
    errorMessage: `retry ${BOUND_KEY}`, attempt: 2,
  }, literals), { errorMessage: `retry ${REDACTED}`, attempt: 2 });
}

function assertPreparedAndEntryContentRedacted(): void {
  assert.deepEqual(redactValue("pi.op.preparation", {
    messages: [{ role: "user", content: `prep ${BOUND_KEY}` }], retainedTail: "plain", previousSummary: `sum ${BOUND_KEY}`,
  }, literals), { messages: [{ role: "user", content: `prep ${REDACTED}` }], retainedTail: "plain", previousSummary: `sum ${REDACTED}` });
  assert.deepEqual(redactEntry({ type: "custom", id: "e1", message: { role: "user", content: [{ type: "text", text: `e ${BOUND_KEY}` }] } } as never, literals),
    { type: "custom", id: "e1", message: { role: "user", content: [{ type: "text", text: `e ${REDACTED}` }] } });
}

void test("redaction rules handle non-record payloads, pending variants and rule-less fields", () => {
  assertPendingNonRecordsRedacted();
  assertPendingVariantsRedacted();
  assertResultAndStateRedacted();
  assertPreparedAndEntryContentRedacted();
});

function reviewedContentPayload() {
  return {
    query: "Uji",
    headers: [{ name: "x-api-key", value: UNBOUND_KEY }],
    attempts: [{ detail: `first ${BOUND_KEY}`, count: 1 }, { detail: "second", count: 2 }],
  };
}

function reviewedContentExpected() {
  return {
    query: "Uji",
    headers: [{ name: "x-api-key", value: UNBOUND_KEY }],
    attempts: [{ detail: `first ${REDACTED}`, count: 1 }, { detail: "second", count: 2 }],
  };
}

void test("reviewed content namespaces keep ordinary structure and redact literals in nested arrays", () => {
  const redacted = redactValue("pi.op.tool_args", reviewedContentPayload(), literals);
  assert.deepEqual(redacted, reviewedContentExpected());
});
