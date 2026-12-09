/**
 * Coerce an unknown JSON value to a finite number, or null.
 *
 * A number or a non-blank numeric string reads as itself, so a degree of 0
 * survives; blank strings, null, booleans, NaN and the infinities are all
 * "absent".
 */
export function asNum(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}
