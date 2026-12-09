import type { Rgba } from "./png-pixels";

/**
 * A wide gradient within one colour family: dark to light at one saturation,
 * its hue turning by at most `hueTurn` degrees on the way. The kind of
 * placeholder a share card must never be mistaken for artwork.
 */
export interface OneFamilyGradient {
  readonly hue: number;
  readonly hueTurn: number;
  readonly direction: "across" | "down" | "diagonal";
}

/** Small enough to scan hundreds of them quickly; the palette measure works in shares, so size does not matter. */
const WIDTH = 300;
const HEIGHT = 158;
const SATURATION = 0.7;
const DARKEST = 0.12;
const LIGHTEST = 0.88;

/** HSL to 8-bit RGB (CSS Color 4, "Converting HSL colors to sRGB"). */
function hslToRgb(hue: number, saturation: number, lightness: number): Rgba {
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12, a = saturation * Math.min(lightness, 1 - lightness);
    return Math.round(255 * (lightness - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [channel(0), channel(8), channel(4), 255];
}

function progress(direction: OneFamilyGradient["direction"], x: number, y: number): number {
  if (direction === "across") return x / (WIDTH - 1);
  if (direction === "down") return y / (HEIGHT - 1);
  return (x + y) / (WIDTH + HEIGHT - 2);
}

export function oneFamilyGradient({ hue, hueTurn, direction }: OneFamilyGradient): Rgba[] {
  const pixels: Rgba[] = [];
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const t = progress(direction, x, y);
      pixels.push(hslToRgb((hue + hueTurn * t) % 360, SATURATION, DARKEST + (LIGHTEST - DARKEST) * t));
    }
  }
  return pixels;
}
