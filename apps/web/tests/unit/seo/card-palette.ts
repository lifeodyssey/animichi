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
const HUE_FAMILY_DEGREES = 15;
/** The share of the card's pixels a hue family must cover to count. */
const MIN_FAMILY_SHARE = 0.01;
/** Below this chroma (max − min channel, 0–255) a colour is a grey and has no hue. */
const MIN_CHROMA = 32;

/** 16 levels a channel, so compression noise folds into its neighbours. */
function pixelsPerColour(rgba: readonly Rgba[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const [r, g, b] of rgba) {
    const colour = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    counts.set(colour, (counts.get(colour) ?? 0) + 1);
  }
  return counts;
}

/** A 16-level colour back to the middle of its range. */
function channels(colour: number): readonly [number, number, number] {
  return [((colour >> 8) << 4) + 8, (((colour >> 4) & 15) << 4) + 8, ((colour & 15) << 4) + 8];
}

/** The colour's hue family, or `undefined` for a grey. */
function hueFamily([r, g, b]: readonly [number, number, number]): number | undefined {
  const max = Math.max(r, g, b), chroma = max - Math.min(r, g, b);
  if (chroma < MIN_CHROMA) return undefined;
  const sextant = max === r ? ((g - b) / chroma + 6) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
  return Math.floor((sextant * 60) / HUE_FAMILY_DEGREES);
}

function familiesCovering(covering: readonly (readonly [number, number])[], total: number): number {
  const shares = new Map<number, number>();
  for (const [colour, pixels] of covering) {
    const family = hueFamily(channels(colour));
    if (family !== undefined) shares.set(family, (shares.get(family) ?? 0) + pixels / total);
  }
  return [...shares.values()].filter((share) => share >= MIN_FAMILY_SHARE).length;
}

function lightnessSpread(rgba: readonly Rgba[]): number {
  const lightness = rgba.map(([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255).sort((a, b) => a - b);
  const percentile = (share: number) => lightness[Math.floor(share * (lightness.length - 1))] ?? 0;
  return percentile(0.98) - percentile(0.02);
}

export function cardPalette(rgba: readonly Rgba[]): CardPalette {
  const covering = [...pixelsPerColour(rgba)].filter(([, pixels]) => pixels >= MIN_COLOUR_SHARE * rgba.length);
  return { coveringColours: covering.length, hueFamilies: familiesCovering(covering, rgba.length), lightnessSpread: lightnessSpread(rgba) };
}
