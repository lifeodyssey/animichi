/**
 * Deterministic Bangumi OKLCH hue derivation: one pure function, no port.
 * The same bangumi id always yields the same hue in [0, 360).
 */

const HUE_RANGE = 360;
const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/** Canonical signature works keep their owner-locked artboard hue instead of
 * a hash accident: Euphonium = Uji-River Teal (202), Your Name = Sora Sky
 * (250), Yuru Camp = Pine Green (148). `12345` is the dev-mock Euphonium id. */
const CANONICAL_HUES: Readonly<Record<string, number>> = {
  eupho: 202, "2800": 202, "115908": 202, "12345": 202, "響け！ユーフォニアム": 202,
  kimi: 250, "160209": 250, "1001": 250, "君の名は。": 250,
  yuru: 148, "207195": 148, "ゆるキャン△": 148,
};

/** Derive the stable hue angle (degrees) for a Bangumi id. */
export function bangumiHueFor(bangumiId: string): number {
  const raw = bangumiId.trim();
  const anchored = CANONICAL_HUES[raw.toLowerCase()] ?? CANONICAL_HUES[raw];
  if (anchored !== undefined) return anchored;
  let hash = FNV_OFFSET_BASIS;
  for (let index = 0; index < bangumiId.length; index += 1) {
    hash = Math.imul(hash ^ bangumiId.charCodeAt(index), FNV_PRIME) >>> 0;
  }
  return hash % HUE_RANGE;
}
