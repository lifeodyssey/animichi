import assert from "node:assert/strict";
import { test } from "node:test";
import { KeyLiterals } from "../src/agent/egress/key-literals.ts";
import {
  REDACTED, SecretScrub,
  type ScrubbableValue,
} from "../src/agent/egress/secret-scrub.ts";
const BOUND_KEY = "x1x1-x1x1-x1x1-x1x1";
const SHAPED_KEY = "sk-proj-0Aa0Aa0Aa0Aa0Aa0Aa0Aa0Aa";
const literals = new KeyLiterals([BOUND_KEY]);
void test("payload scrubs nested records, tuples, non-enumerable fields, errors and cycles without mutating input", () => {
  const cyclic: Record<string, unknown> = { secret: BOUND_KEY, note: `see ${BOUND_KEY}` };
  cyclic.self = cyclic;
  const arrayCycle: unknown[] = [];
  arrayCycle.push(arrayCycle);
  const error = new Error(`boom ${BOUND_KEY}`);
  error.name = "TypeError";
  Object.defineProperty(error, "hidden", { value: BOUND_KEY, enumerable: false });
  const input = { nil: null, count: 3, cyclic, arrayCycle, error,
    headers: [{ name: "authorization", value: BOUND_KEY }, { name: "x-trace", value: "kept" }],
    tuple: ["apiKey", "opaque"], plainTuple: ["label", "opaque"] };
  const scrubbed = new SecretScrub([BOUND_KEY]).payload(input as unknown as ScrubbableValue) as {
    cyclic: unknown; arrayCycle: unknown; headers: unknown; tuple: unknown; plainTuple: unknown; error: { message: string; name: string } };
  const text = JSON.stringify(scrubbed);
  assert.equal(text.includes(BOUND_KEY), false);
  assert.equal(text.includes(REDACTED), true);
  assert.equal(text.includes("kept"), true);
  assert.deepEqual(scrubbed.cyclic, { secret: REDACTED, note: `see ${REDACTED}`, self: REDACTED });
  assert.deepEqual(scrubbed.arrayCycle, [REDACTED]);
  assert.deepEqual(scrubbed.headers, [{ name: "authorization", value: REDACTED }, { name: "x-trace", value: "kept" }]);
  assert.deepEqual(scrubbed.tuple, ["apiKey", REDACTED]);
  assert.deepEqual(scrubbed.plainTuple, ["label", "opaque"]);
  assert.equal(scrubbed.error.message, `boom ${REDACTED}`);
  assert.equal(scrubbed.error.name, "TypeError");
  const hiddenScrubbed = Object.getOwnPropertyDescriptor(scrubbed.error, "hidden");
  assert.ok(hiddenScrubbed);
  assert.equal(hiddenScrubbed.value, REDACTED);
  assert.equal((input.cyclic as { secret: string }).secret, BOUND_KEY);
  assert.equal(input.error.message, `boom ${BOUND_KEY}`);
});
void test("fail-closed values redact secret fields, sensitive attributes, errors, non-enumerables and cycles", () => {
  const cyclic: Record<string, unknown> = { token: BOUND_KEY, note: `q=${BOUND_KEY}` };
  cyclic.self = cyclic;
  const arrayCycle: unknown[] = [];
  arrayCycle.push(arrayCycle);
  const error = new Error(`boom ${SHAPED_KEY}`, { cause: new Error(`inner ${BOUND_KEY}`) });
  Object.defineProperty(error, "hidden", { value: BOUND_KEY, enumerable: false });
  const input = { nil: null, count: 4, cyclic, arrayCycle, error,
    headers: [{ name: `x-api-key-${BOUND_KEY}`, value: BOUND_KEY, extra: "keep" }],
    tuple: ["api-key", "opaque"], plainTuple: ["label", "opaque"], mixedPair: [1, BOUND_KEY] };
  const redacted = literals.failClosedValue(input) as {
    cyclic: unknown; arrayCycle: unknown; headers: unknown; tuple: unknown; plainTuple: unknown;
    mixedPair: unknown; error: { message: string; cause: { message: string } } };
  const text = JSON.stringify(redacted);
  assert.equal(text.includes(BOUND_KEY), false);
  assert.equal(text.includes(SHAPED_KEY), false);
  assert.deepEqual(redacted.cyclic, { token: REDACTED, note: `q=${REDACTED}`, self: REDACTED });
  assert.deepEqual(redacted.arrayCycle, [REDACTED]);
  assert.deepEqual(redacted.headers, [{ name: `x-api-key-${REDACTED}`, value: REDACTED, extra: "keep" }]);
  assert.deepEqual(redacted.tuple, ["api-key", REDACTED]);
  assert.deepEqual(redacted.plainTuple, ["label", "opaque"]);
  assert.deepEqual(redacted.mixedPair, [1, REDACTED]);
  assert.equal(redacted.error.message, `boom ${REDACTED}`);
  assert.equal(redacted.error.cause.message, `inner ${REDACTED}`);
  const hiddenRedacted = Object.getOwnPropertyDescriptor(redacted.error, "hidden");
  assert.ok(hiddenRedacted);
  assert.equal(hiddenRedacted.value, REDACTED);
});
void test("fail-closed and reflected structures preserve unchanged objects and redact only their own layer", () => {
  const plain = { modelId: "gpt-4.1", ordinary: "Uji" };
  assert.equal(literals.failClosedValue(plain), plain);
  assert.equal(literals.reflectedValue(plain), plain);
  const nonEnumerable = {};
  Object.defineProperty(nonEnumerable, "hidden", { value: BOUND_KEY, enumerable: false });
  assert.deepEqual(literals.failClosedValue(nonEnumerable), { hidden: REDACTED });
  assert.deepEqual(literals.failClosedValue({ [`prefix-${BOUND_KEY}`]: BOUND_KEY }), { [`prefix-${REDACTED}`]: REDACTED });
  const error = new TypeError("broken");
  assert.deepEqual(literals.failClosedValue(error), { name: "TypeError", message: "broken", stack: undefined });
  assert.deepEqual(literals.reflectedValue({ apiKey: BOUND_KEY }), { apiKey: REDACTED });
});
void test("reflected values redact credential fields and bound literals while keeping non-sensitive values", () => {
  const redacted = literals.reflectedValue({
    provider: `openai:${SHAPED_KEY}:${BOUND_KEY}`,
    base_url: `https://api.openai.com/v1/${BOUND_KEY}?key=opaque-token`,
    url: `https://${BOUND_KEY}@api.openai.com/v1`, uri: "https://example.com/?token=opaque-token",
    endpoint: `${BOUND_KEY}/endpoint`, urlNumber: 42, baseUrl: { nested: `keeps ${BOUND_KEY}` },
    modelId: "gpt-4.1", operationId: "operation-1", other: `keeps ${BOUND_KEY}`,
    note: BOUND_KEY, count: 7, label: "Uji",
    headers: [{ headerName: `x-token-${BOUND_KEY}`, value: BOUND_KEY }],
    tuple: ["token", "opaque"], mixed: [7, "plain"],
  }) as Record<string, unknown>;
  assert.equal(redacted.provider, `openai:${REDACTED}:${REDACTED}`);
  assert.equal(redacted.base_url, `https://api.openai.com/v1/${REDACTED}?key=${REDACTED}`);
  assert.equal(redacted.url, `https://${REDACTED}@api.openai.com/v1`);
  assert.equal(redacted.uri, `https://example.com/?token=${REDACTED}`); assert.equal(redacted.endpoint, `${REDACTED}/endpoint`);
  assert.equal(redacted.urlNumber, 42); assert.deepEqual(redacted.baseUrl, { nested: `keeps ${REDACTED}` });
  assert.equal(redacted.modelId, "gpt-4.1"); assert.equal(redacted.operationId, "operation-1");
  assert.equal(redacted.other, `keeps ${REDACTED}`); assert.equal(redacted.note, REDACTED);
  assert.equal(redacted.count, 7); assert.equal(redacted.label, "Uji");
  assert.deepEqual(redacted.headers, [{ headerName: `x-token-${REDACTED}`, value: REDACTED }]);
  assert.deepEqual(redacted.tuple, ["token", REDACTED]); assert.deepEqual(redacted.mixed, [7, "plain"]);
});
void test("key literal sets combine through union and report emptiness", () => {
  const combined = KeyLiterals.union([literals, new KeyLiterals([""]), KeyLiterals.NONE]);
  assert.equal(KeyLiterals.NONE.isEmpty, true);
  assert.equal(combined.isEmpty, false);
  assert.equal(combined.text(`a ${BOUND_KEY}`), `a ${REDACTED}`);
  const short = new KeyLiterals(["ab"]);
  assert.equal(short.heldTail(""), 0);
  assert.equal(short.heldTail("zzz"), 0);
  assert.equal(short.heldTail("a"), 1);
  assert.equal(KeyLiterals.NONE.heldTail("x"), 0);
});
void test("literal values redact JSON-escaped forms and non-enumerable fields without mutating input", () => {
  const quoted = `quote"key`;
  const escaped = new KeyLiterals([quoted]);
  const cyclic: Record<string, unknown> = { note: `a ${quoted}` };
  cyclic.self = cyclic;
  assert.deepEqual(escaped.value(cyclic), { note: `a ${REDACTED}`, self: REDACTED });
  const payload = { text: `a ${quoted} b`, json: JSON.stringify({ k: quoted }) };
  const before = { ...payload };
  const redacted = escaped.value(payload);
  assert.deepEqual(redacted, { text: `a ${REDACTED} b`, json: `{"k":"${REDACTED}"}` });
  assert.deepEqual(payload, before);
  assert.equal(escaped.text(quoted), REDACTED);
  const holder: Record<string, string> = {};
  holder[`key-${quoted}`] = "value";
  Object.defineProperty(holder, "hidden", { value: quoted, enumerable: false });
  const structured = escaped.value(holder);
  assert.deepEqual(structured, { [`key-${REDACTED}`]: "value", hidden: REDACTED });
});
