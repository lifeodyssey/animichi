import assert from "node:assert/strict";
import { test } from "node:test";
import { KeyLiterals } from "../src/agent/egress/key-literals.ts";
import { REDACTED } from "../src/agent/egress/secret-scrub.ts";
const BOUND_KEY = "x1x1-x1x1-x1x1-x1x1";
const literals = new KeyLiterals([BOUND_KEY]);

void test("key literal sets combine through union and report emptiness", () => {
  const combined = KeyLiterals.union([literals, new KeyLiterals([""]), KeyLiterals.NONE]);
  assert.equal(KeyLiterals.NONE.isEmpty, true);
  assert.equal(combined.isEmpty, false);
  assert.equal(combined.text(`a ${BOUND_KEY}`), `a ${REDACTED}`);
});

void test("key literal held tails detect partial key prefixes", () => {
  const short = new KeyLiterals(["ab"]);
  assert.equal(short.heldTail(""), 0);
  assert.equal(short.heldTail("zzz"), 0);
  assert.equal(short.heldTail("a"), 1);
  assert.equal(KeyLiterals.NONE.heldTail("x"), 0);
});

function selfCyclic(value: Record<string, unknown>): Record<string, unknown> {
  value.self = value;
  return value;
}

function quotedHolder(quoted: string): Record<string, string> {
  const holder: Record<string, string> = {};
  holder[`key-${quoted}`] = "value";
  Object.defineProperty(holder, "hidden", { value: quoted, enumerable: false });
  return holder;
}

function assertJsonEscapedFormsRedacted(): void {
  const quoted = `quote"key`;
  const escaped = new KeyLiterals([quoted]);
  const payload = { text: `a ${quoted} b`, json: JSON.stringify({ k: quoted }) };
  const before = { ...payload };
  const redacted = escaped.value(payload);
  assert.deepEqual(redacted, { text: `a ${REDACTED} b`, json: `{"k":"${REDACTED}"}` });
  assert.deepEqual(payload, before);
  assert.equal(escaped.text(quoted), REDACTED);
}

function assertCyclesAndHiddenFieldsRedacted(): void {
  const quoted = `quote"key`;
  const escaped = new KeyLiterals([quoted]);
  const cyclic = selfCyclic({ note: `a ${quoted}` });
  assert.deepEqual(escaped.value(cyclic), { note: `a ${REDACTED}`, self: REDACTED });
  const structured = escaped.value(quotedHolder(quoted));
  assert.deepEqual(structured, { [`key-${REDACTED}`]: "value", hidden: REDACTED });
}

void test("literal values redact JSON-escaped forms and non-enumerable fields without mutating input", () => {
  assertJsonEscapedFormsRedacted();
  assertCyclesAndHiddenFieldsRedacted();
});
