/**
 * One `Range` request header value, as the R2 asset proxies read it
 * (`proxy/tiles.ts`, `proxy/docs-assets.ts`).
 *
 * The three answers are three KINDS rather than a `T | null | undefined`,
 * because a caller must never confuse them: `whole` is the whole object,
 * `unsatisfiable` is a 416, and `slice` is the range to hand R2. A tri-state
 * union leaves that up to the reader — this was the tile arm's own parsing
 * before #1650, and two arms reading one header grammar is exactly when an
 * unnamed third state turns into a silently wrong gate. The tile arm's tests
 * still cover the grammar through `/tiles/*`.
 */

/** The slice forms R2's `get({ range })` accepts. */
export type ByteRange =
  | Readonly<{ offset: number; length?: number }>
  | Readonly<{ offset?: number; length: number }>
  | Readonly<{ suffix: number }>;

/** What one `Range` header asked for: no header is the whole object, a header
 * naming a slice is that slice, and a header naming no possible slice is the
 * 416 the arm answers with. */
export type RangeDecision =
  | Readonly<{ kind: "whole" }>
  | Readonly<{ kind: "unsatisfiable" }>
  | Readonly<{ kind: "slice"; range: ByteRange }>;

const RANGE_PATTERN = /^bytes=(\d+)-(\d*)$/;
const SUFFIX_RANGE_PATTERN = /^bytes=-(\d+)$/;
const WHOLE: RangeDecision = { kind: "whole" };
const UNSATISFIABLE: RangeDecision = { kind: "unsatisfiable" };

function parseSafeUint(digits: string | undefined): number | undefined {
  if (!digits) return undefined;
  const value = Number(digits);
  return Number.isSafeInteger(value) ? value : undefined;
}

function boundedSlice(offset: number, endDigits: string | undefined): ByteRange | undefined {
  if (endDigits === "") return { offset };
  const end = parseSafeUint(endDigits);
  if (end === undefined || end < offset) return undefined;
  const length = end - offset + 1;
  return Number.isSafeInteger(length) ? { offset, length } : undefined;
}

function parseFirstRange(value: string): ByteRange | undefined {
  const range = RANGE_PATTERN.exec(value);
  const offset = parseSafeUint(range?.[1]);
  return offset === undefined ? undefined : boundedSlice(offset, range?.[2]);
}

function parseSuffixRange(value: string): ByteRange | undefined {
  const suffix = SUFFIX_RANGE_PATTERN.exec(value);
  const length = parseSafeUint(suffix?.[1]);
  return length !== undefined && length > 0 ? { suffix: length } : undefined;
}

/** No header reads the whole object; a header naming no slice is refused. */
export function parseByteRange(value: string | null): RangeDecision {
  if (value === null) return WHOLE;
  const range = parseFirstRange(value) ?? parseSuffixRange(value);
  return range === undefined ? UNSATISFIABLE : { kind: "slice", range };
}

/** Whether a parsed `ByteRange` selects at least one byte from an object of `size` bytes. */
function isByteRangeSatisfiable(range: ByteRange, size: number): boolean {
  if (size <= 0) return false;
  if ("suffix" in range) return range.suffix > 0;
  return (range.offset ?? 0) < size && (range.length === undefined || range.length > 0);
}

/** Whether a `RangeDecision` selects a valid non-empty slice of an object of `size` bytes. */
export function satisfiesRangeDecision(
  decision: RangeDecision, size: number, resolved?: Readonly<{ offset: number; length: number }>,
): boolean {
  if (decision.kind === "whole") return true;
  if (decision.kind === "unsatisfiable" || !isByteRangeSatisfiable(decision.range, size)) return false;
  return resolved === undefined || (resolved.length > 0 && resolved.offset < size);
}

/** RFC 9110 §14.4 `Content-Range` value for a satisfied slice, or undefined for a whole read. */
export function contentRangeHeader(
  decision: RangeDecision, size: number, resolved?: Readonly<{ offset: number; length: number }>,
): string | undefined {
  if (decision.kind !== "slice" || !resolved) return undefined;
  return `bytes ${String(resolved.offset)}-${String(resolved.offset + resolved.length - 1)}/${String(size)}`;
}

/** RFC 9110 §14.4 `Content-Range` value for a 416 answer when the object's size is known. */
export function unsatisfiedContentRange(size: number): string {
  return `bytes */${String(size)}`;
}

/** R2 `get` options for a `RangeDecision`: a slice passes its range, anything else omits it. */
export function rangeGetOptions(decision: RangeDecision): Readonly<{ range: ByteRange }> | undefined {
  return decision.kind === "slice" ? { range: decision.range } : undefined;
}
