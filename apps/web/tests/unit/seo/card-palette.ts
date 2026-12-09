import type { Rgba } from "./png-pixels";

/**
 * What a share card's colours say about it: how many colours cover a real part
 * of it, how many hue families those colours fall into, and how far its
 * lightest pixels are from its darkest. A placeholder fails at least one: flat
 * fills and anti-aliased lettering have few covering colours, a gradient within
 * one colour family has one or two hues, a greyscale card has none.
 */
export interface CardPalette {
  readonly coveringColours: number;
  readonly hueFamilies: number;
  readonly lightnessSpread: number;
}

/** The share of the card's pixels a colour must cover to count: anti-aliased edges never reach it. */
const MIN_COLOUR_SHARE = 0.0005;
/** Width of one hue family on the colour wheel. */
const HUE_FAMILY_DEGREES = 20;
/** The share of the card's pixels a hue family must cover to count. */
const MIN_FAMILY_SHARE = 0.01;
/** Below this chroma (max − min channel, 0–255) a pixel is a grey and has no hue. */
const MIN_CHROMA = 24;
/** Colours are counted at 16 levels a channel, so compression noise folds into its neighbours. */
const COLOUR_LEVELS = 4096;
const LIGHTNESS_LEVELS = 256;

function colourOf([r, g, b]: Rgba): number {
  return ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
}

function pixelsPerColour(rgba: readonly Rgba[]): Uint32Array {
  const counts = new Uint32Array(COLOUR_LEVELS);
  for (const pixel of rgba) counts[colourOf(pixel)] = (counts[colourOf(pixel)] ?? 0) + 1;
  return counts;
}

/** The pixel's hue family, from its own channels, or `undefined` for a grey. */
function hueFamily([r, g, b]: Rgba): number | undefined {
  const max = Math.max(r, g, b), chroma = max - Math.min(r, g, b);
  if (chroma < MIN_CHROMA) return undefined;
  const sextant = max === r ? ((g - b) / chroma + 6) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
  return Math.floor((sextant * 60) / HUE_FAMILY_DEGREES);
}

/** Hue families among the pixels whose colour covers enough of the card, each family covering enough of it too. */
function familiesCovering(rgba: readonly Rgba[], counts: Uint32Array, minPixels: number): number {
  const families = new Uint32Array(360 / HUE_FAMILY_DEGREES);
  for (const pixel of rgba) {
    const family = (counts[colourOf(pixel)] ?? 0) >= minPixels ? hueFamily(pixel) : undefined;
    if (family !== undefined) families[family] = (families[family] ?? 0) + 1;
  }
  return families.filter((pixels) => pixels >= MIN_FAMILY_SHARE * rgba.length).length;
}

/** Lightness at a share of the way up from the darkest pixel, read from a 256-level histogram. */
function lightnessAt(histogram: Uint32Array, share: number, total: number): number {
  let seen = 0;
  for (let level = 0; level < LIGHTNESS_LEVELS; level++) {
    seen += histogram[level] ?? 0;
    if (seen > share * (total - 1)) return level / (LIGHTNESS_LEVELS - 1);
  }
  return 1;
}

function lightnessSpread(rgba: readonly Rgba[]): number {
  const histogram = new Uint32Array(LIGHTNESS_LEVELS);
  for (const [r, g, b] of rgba) {
    const level = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    histogram[level] = (histogram[level] ?? 0) + 1;
  }
  return lightnessAt(histogram, 0.98, rgba.length) - lightnessAt(histogram, 0.02, rgba.length);
}

export function cardPalette(rgba: readonly Rgba[]): CardPalette {
  const counts = pixelsPerColour(rgba), minPixels = MIN_COLOUR_SHARE * rgba.length;
  return {
    coveringColours: counts.filter((pixels) => pixels >= minPixels).length,
    hueFamilies: familiesCovering(rgba, counts, minPixels),
    lightnessSpread: lightnessSpread(rgba),
  };
}
