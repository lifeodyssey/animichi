/**
 * `HueAccent` — the deterministic per-Bangumi hue marker. The hue is data
 * (derived from the Bangumi id by `bangumiHueFor`), not a design token, so it
 * travels as a `--bangumi-hue` custom property on the element itself — the
 * same documented exception `Badge` carries in the primitives layer. It is
 * purely decorative: never the only carrier of meaning.
 */

import type { CSSProperties } from "react";
import { cn } from "../../lib/utils";

export type HueAccentProps = Readonly<{
  hueDegrees: number;
  variant?: "dot" | "strip";
  className?: string;
}>;

export function hueStyle(hueDegrees: number): CSSProperties {
  return { "--bangumi-hue": hueDegrees, "--anime-hue": hueDegrees } as CSSProperties;
}

export function HueAccent({ hueDegrees, variant = "dot", className }: HueAccentProps) {
  const shape = variant === "dot" ? "h-3 w-3 rounded-full" : "h-full w-1 rounded-full";
  return <span aria-hidden="true" style={hueStyle(hueDegrees)} className={cn("bg-bangumi shrink-0", shape, className)} />;
}
