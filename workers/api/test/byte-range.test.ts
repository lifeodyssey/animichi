/**
 * SUT: `src/proxy/byte-range.ts` (`parseByteRange`).
 *
 * Guards HTTP `Range` header parsing at the private R2 proxy boundary so only
 * safe-integer byte slices reach `bucket.get(key, { range })`, while syntax
 * errors, inverted bounds, zero suffixes, and IEEE-754 unsafe integers resolve
 * to `{ kind: "unsatisfiable" }` (HTTP 416) instead of throwing `TypeError`
 * inside R2 and triggering false 503 storage alerts.
 *
 * test-type: unit (pure parser, no bindings or clock).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { parseByteRange, satisfiesRangeDecision, type RangeDecision } from "../src/proxy/byte-range.ts";

const MAX_SAFE = String(Number.MAX_SAFE_INTEGER);
const ABOVE_MAX_SAFE = "9007199254740992";
const HUGE_DECIMAL = "99999999999999999999999999";
const INFINITY_DECIMAL = "9".repeat(400);

const VALID_RANGES: readonly (readonly [string | null, RangeDecision])[] = [
  [null, { kind: "whole" }],
  ["bytes=0-0", { kind: "slice", range: { offset: 0, length: 1 } }],
  ["bytes=8-15", { kind: "slice", range: { offset: 8, length: 8 } }],
  ["bytes=100-", { kind: "slice", range: { offset: 100 } }],
  ["bytes=-4", { kind: "slice", range: { suffix: 4 } }],
  [`bytes=${MAX_SAFE}-`, { kind: "slice", range: { offset: Number.MAX_SAFE_INTEGER } }],
  [`bytes=${MAX_SAFE}-${MAX_SAFE}`, { kind: "slice", range: { offset: Number.MAX_SAFE_INTEGER, length: 1 } }],
  [`bytes=1-${MAX_SAFE}`, { kind: "slice", range: { offset: 1, length: Number.MAX_SAFE_INTEGER } }],
  [`bytes=-${MAX_SAFE}`, { kind: "slice", range: { suffix: Number.MAX_SAFE_INTEGER } }],
];

const UNSATISFIABLE_RANGES: readonly (readonly [string, string])[] = [
  ["empty header", ""],
  ["non-bytes unit", "items=0-5"],
  ["missing bounds", "bytes=-"],
  ["multi-range request", "bytes=0-1, 2-3"],
  ["inverted end before start", "bytes=8-2"],
  ["zero suffix length", "bytes=-0"],
  ["offset at MAX_SAFE_INTEGER + 1", `bytes=${ABOVE_MAX_SAFE}-`],
  ["huge decimal offset", `bytes=${HUGE_DECIMAL}-`],
  ["offset overflowing to Infinity", `bytes=${INFINITY_DECIMAL}-`],
  ["end at MAX_SAFE_INTEGER + 1", `bytes=0-${ABOVE_MAX_SAFE}`],
  ["huge decimal end", `bytes=10-${HUGE_DECIMAL}`],
  ["end overflowing to Infinity", `bytes=0-${INFINITY_DECIMAL}`],
  ["safe bounds whose inclusive length overflows MAX_SAFE_INTEGER", `bytes=0-${MAX_SAFE}`],
  ["suffix at MAX_SAFE_INTEGER + 1", `bytes=-${ABOVE_MAX_SAFE}`],
  ["huge decimal suffix", `bytes=-${HUGE_DECIMAL}`],
  ["suffix overflowing to Infinity", `bytes=-${INFINITY_DECIMAL}`],
];

for (const [header, expected] of VALID_RANGES) {
  void test(`parseByteRange(${String(header)}) resolves to the expected decision`, () => {
    assert.deepEqual(parseByteRange(header), expected);
  });
}

for (const [label, header] of UNSATISFIABLE_RANGES) {
  void test(`parseByteRange rejects ${label} as unsatisfiable`, () => {
    assert.deepEqual(parseByteRange(header), { kind: "unsatisfiable" });
  });
}

void test("satisfiesRangeDecision enforces object size and resolved slice length bounds", () => {
  assert.equal(satisfiesRangeDecision({ kind: "whole" }, 0), true);
  assert.equal(satisfiesRangeDecision({ kind: "unsatisfiable" }, 500), false);
  assert.equal(satisfiesRangeDecision({ kind: "slice", range: { offset: 0, length: 1 } }, 0), false);
  assert.equal(satisfiesRangeDecision({ kind: "slice", range: { suffix: 4 } }, 0), false);
  assert.equal(satisfiesRangeDecision({ kind: "slice", range: { suffix: 4 } }, 10), true);
  assert.equal(satisfiesRangeDecision({ kind: "slice", range: { offset: 499 } }, 500), true);
  assert.equal(satisfiesRangeDecision({ kind: "slice", range: { offset: 500 } }, 500), false);
  assert.equal(satisfiesRangeDecision({ kind: "slice", range: { offset: 0, length: 10 } }, 500, { offset: 0, length: 0 }), false);
});
