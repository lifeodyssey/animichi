/**
 * Deterministic Bangumi OKLCH hue derivation: one pure function, no port.
 * The same bangumi id always yields the same hue in [0, 360).
 */

const HUE_RANGE = 360;
const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/** Derive the stable hue angle (degrees) for a Bangumi id. */
export function bangumiHueFor(bangumiId: string): number {
  let hash = FNV_OFFSET_BASIS;
  for (let index = 0; index < bangumiId.length; index += 1) {
    hash = Math.imul(hash ^ bangumiId.charCodeAt(index), FNV_PRIME) >>> 0;
  }
  return hash % HUE_RANGE;
}
