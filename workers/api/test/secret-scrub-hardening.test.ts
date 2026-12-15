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

interface PayloadResult {
  cyclic: unknown; arrayCycle: unknown; headers: unknown; tuple: unknown; plainTuple: unknown;
  error: { message: string; name: string };
}
interface FailClosedResult {
  cyclic: unknown; arrayCycle: unknown; headers: unknown; tuple: unknown; plainTuple: unknown;
  mixedPair: unknown; error: { message: string; cause: { message: string } };
}

function selfCyclic(value: Record<string, unknown>): Record<string, unknown> {
  value.self = value;
  return value;
}

function arrayCycle(): unknown[] {
  const cycle: unknown[] = [];
  cycle.push(cycle);
  return cycle;
}

function errorWithHidden(message: string, hidden: string): Error {
  const error = new Error(message);
  Object.defineProperty(error, "hidden", { value: hidden, enumerable: false });
  return error;
}

function errorWithCause(message: string, cause: string, hidden: string): Error {
  const error = new Error(message, { cause: new Error(cause) });
  Object.defineProperty(error, "hidden", { value: hidden, enumerable: false });
  return error;
}

function payloadInput() {
  const cyclic = selfCyclic({ secret: BOUND_KEY, note: `see ${BOUND_KEY}` });
  const error = errorWithHidden(`boom ${BOUND_KEY}`, BOUND_KEY);
  error.name = "TypeError";
  return { nil: null, count: 3, cyclic, arrayCycle: arrayCycle(), error,
    headers: [{ name: "authorization", value: BOUND_KEY }, { name: "x-trace", value: "kept" }],
    tuple: ["apiKey", "opaque"], plainTuple: ["label", "opaque"] };
}

function payloadScrubbed(input: unknown): PayloadResult {
  return new SecretScrub([BOUND_KEY]).payload(input as ScrubbableValue) as unknown as PayloadResult;
}

function assertPayloadText(scrubbed: PayloadResult): void {
  const text = JSON.stringify(scrubbed);
  assert.equal(text.includes(BOUND_KEY), false);
  assert.equal(text.includes(REDACTED), true);
  assert.equal(text.includes("kept"), true);
}

function assertPayloadShape(scrubbed: PayloadResult): void {
  assert.deepEqual(scrubbed.cyclic, { secret: REDACTED, note: `see ${REDACTED}`, self: REDACTED });
  assert.deepEqual(scrubbed.arrayCycle, [REDACTED]);
  assert.deepEqual(scrubbed.headers, [{ name: "authorization", value: REDACTED }, { name: "x-trace", value: "kept" }]);
  assert.deepEqual(scrubbed.tuple, ["apiKey", REDACTED]);
  assert.deepEqual(scrubbed.plainTuple, ["label", "opaque"]);
}

function assertPayloadError(scrubbed: PayloadResult, input: ReturnType<typeof payloadInput>): void {
  assert.equal(scrubbed.error.message, `boom ${REDACTED}`);
  assert.equal(scrubbed.error.name, "TypeError");
  const hiddenScrubbed = Object.getOwnPropertyDescriptor(scrubbed.error, "hidden");
  assert.ok(hiddenScrubbed);
  assert.equal(hiddenScrubbed.value, REDACTED);
  assert.equal((input.cyclic as { secret: string }).secret, BOUND_KEY);
  assert.equal(input.error.message, `boom ${BOUND_KEY}`);
}

void test("payload scrubs nested records, tuples, non-enumerable fields, errors and cycles without mutating input", () => {
  const input = payloadInput();
  const scrubbed = payloadScrubbed(input);
  assertPayloadText(scrubbed);
  assertPayloadShape(scrubbed);
  assertPayloadError(scrubbed, input);
});

function failClosedInput() {
  const cyclic = selfCyclic({ token: BOUND_KEY, note: `q=${BOUND_KEY}` });
  const error = errorWithCause(`boom ${SHAPED_KEY}`, `inner ${BOUND_KEY}`, BOUND_KEY);
  return { nil: null, count: 4, cyclic, arrayCycle: arrayCycle(), error,
    headers: [{ name: `x-api-key-${BOUND_KEY}`, value: BOUND_KEY, extra: "keep" }],
    tuple: ["api-key", "opaque"], plainTuple: ["label", "opaque"], mixedPair: [1, BOUND_KEY] };
}

function failClosedScrubbed(input: unknown): FailClosedResult {
  return literals.failClosedValue(input) as FailClosedResult;
}

function assertFailClosedText(redacted: FailClosedResult): void {
  const text = JSON.stringify(redacted);
  assert.equal(text.includes(BOUND_KEY), false);
  assert.equal(text.includes(SHAPED_KEY), false);
}

function assertFailClosedShape(redacted: FailClosedResult): void {
  assert.deepEqual(redacted.cyclic, { token: REDACTED, note: `q=${REDACTED}`, self: REDACTED });
  assert.deepEqual(redacted.arrayCycle, [REDACTED]);
  assert.deepEqual(redacted.headers, [{ name: `x-api-key-${REDACTED}`, value: REDACTED, extra: "keep" }]);
  assert.deepEqual(redacted.tuple, ["api-key", REDACTED]);
  assert.deepEqual(redacted.plainTuple, ["label", "opaque"]);
  assert.deepEqual(redacted.mixedPair, [1, REDACTED]);
}

function assertFailClosedError(redacted: FailClosedResult): void {
  assert.equal(redacted.error.message, `boom ${REDACTED}`);
  assert.equal(redacted.error.cause.message, `inner ${REDACTED}`);
  const hiddenRedacted = Object.getOwnPropertyDescriptor(redacted.error, "hidden");
  assert.ok(hiddenRedacted);
  assert.equal(hiddenRedacted.value, REDACTED);
}

void test("fail-closed values redact secret fields, sensitive attributes, errors, non-enumerables and cycles", () => {
  const redacted = failClosedScrubbed(failClosedInput());
  assertFailClosedText(redacted);
  assertFailClosedShape(redacted);
  assertFailClosedError(redacted);
});

function assertUnchangedStructuresPreserved(): void {
  const plain = { modelId: "gpt-4.1", ordinary: "Uji" };
  assert.equal(literals.failClosedValue(plain), plain);
  assert.equal(literals.reflectedValue(plain), plain);
}

function assertNonEnumerableAndPrefixedFieldsRedacted(): void {
  const nonEnumerable = {};
  Object.defineProperty(nonEnumerable, "hidden", { value: BOUND_KEY, enumerable: false });
  assert.deepEqual(literals.failClosedValue(nonEnumerable), { hidden: REDACTED });
  assert.deepEqual(literals.failClosedValue({ [`prefix-${BOUND_KEY}`]: BOUND_KEY }), { [`prefix-${REDACTED}`]: REDACTED });
}

function assertErrorAndCredentialFieldsRedacted(): void {
  const error = new TypeError("broken");
  assert.deepEqual(literals.failClosedValue(error), { name: "TypeError", message: "broken", stack: undefined });
  assert.deepEqual(literals.reflectedValue({ apiKey: BOUND_KEY }), { apiKey: REDACTED });
}

void test("fail-closed and reflected structures preserve unchanged objects and redact only their own layer", () => {
  assertUnchangedStructuresPreserved();
  assertNonEnumerableAndPrefixedFieldsRedacted();
  assertErrorAndCredentialFieldsRedacted();
});
