import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { rootHead } from "../../src/routes/__root";
import fontsCss from "../../src/styles/fonts.css?raw";
import globalsCss from "../../src/styles/globals.css?raw";
import { parseFontFaces, parseTokens, srcForCodepoint, tokenValue } from "./stylesheet-probe";

const semanticTokens = parseTokens(globalsCss);
const fontFaces = parseFontFaces(fontsCss);
const publicDir = fileURLToPath(new URL("../../public", import.meta.url));
const MAX_ROOT_FONT_PRELOAD_BYTES = 50_000;
const ZEN_WEIGHTS = [500, 700, 900] as const;

function fontHrefFromSrc(src: string): string {
  const match = /url\("([^"]+)"\)/u.exec(src);
  if (match?.[1] === undefined) throw new Error(`Missing font url in src: ${src}`);
  return match[1];
}

function publicAssetPath(href: string): string {
  return join(publicDir, href.replace(/^\/+/u, ""));
}

function isValidUnicodeRange(value: string | null): boolean {
  if (value === null || value.trim() === "") return false;
  return value.split(",").every((part) => /^U\+[\dA-F]+(?:-[\dA-F]+)?$/iu.test(part.trim()));
}

function rootFontPreloadHrefs(): string[] {
  return rootHead().links.flatMap((link) => {
    const candidate = link as { rel?: string; as?: string; href?: string };
    return candidate.rel === "preload" && candidate.as === "font" && typeof candidate.href === "string"
      ? [candidate.href]
      : [];
  });
}

describe("design token font foundation", () => {
  it("declares unicode-range and font-display swap on every Zen Maru Gothic face", () => {
    const zenFaces = fontFaces.filter(({ family }) => family === "Zen Maru Gothic");
    expect(zenFaces.length).toBeGreaterThan(ZEN_WEIGHTS.length * 2);
    for (const weight of ZEN_WEIGHTS) {
      const weightFaces = zenFaces.filter((face) => face.weight === weight);
      const japaneseSlices = weightFaces.filter((face) => /japanese-\d+-slice-\d+\.woff2/u.test(face.src));
      const latinFaces = weightFaces.filter((face) => /latin-\d+-normal\.woff2/u.test(face.src));
      expect(japaneseSlices.length).toBeGreaterThan(10);
      expect(latinFaces).toHaveLength(1);
    }
    expect(zenFaces.every((face) => face.display === "swap")).toBe(true);
    expect(zenFaces.every((face) => isValidUnicodeRange(face.unicodeRange))).toBe(true);
  });

  it("replaces monolithic Japanese WOFF2 files with self-hosted slice assets", () => {
    const zenFaces = fontFaces.filter(({ family }) => family === "Zen Maru Gothic");
    expect(zenFaces.some((face) => /japanese-\d+-normal\.woff2/u.test(face.src))).toBe(false);
    for (const weight of ZEN_WEIGHTS) {
      const monolithicPath = publicAssetPath(`/fonts/zen-maru-gothic-japanese-${String(weight)}-normal.woff2`);
      expect(existsSync(monolithicPath)).toBe(false);
    }
    const missingAssets = zenFaces
      .map((face) => fontHrefFromSrc(face.src))
      .filter((href) => !existsSync(publicAssetPath(href)));
    expect(missingAssets).toEqual([]);
  });

  it("resolves Japanese and Latin codepoints to the correct Zen Maru Gothic slice", () => {
    expect(tokenValue(semanticTokens, "--app-font-body")).toContain('"Zen Maru Gothic"');
    const japaneseSamples = [0x3042, 0x30a2, 0x65e5, 0x8056, 0x9f8d] as const;
    for (const weight of ZEN_WEIGHTS) {
      expect(srcForCodepoint(fontFaces, "Zen Maru Gothic", weight, 0x0041)).toMatch(
        new RegExp(`latin-${String(weight)}-normal\\.woff2`, "u"),
      );
      for (const codepoint of japaneseSamples) {
        expect(srcForCodepoint(fontFaces, "Zen Maru Gothic", weight, codepoint)).toMatch(
          new RegExp(`japanese-${String(weight)}-slice-\\d+\\.woff2`, "u"),
        );
      }
    }
  });

  it("keeps metric-aligned Zen Maru Gothic fallback faces for all three weights", () => {
    const fallbacks = fontFaces.filter(({ family }) => family === "Zen Maru Gothic fallback");
    expect(fallbacks.map(({ weight }) => weight)).toEqual([500, 700, 900]);
  });
});

describe("root font preload budget", () => {
  it("preloads only lightweight root fonts and never monolithic Japanese files", () => {
    const preloads = rootFontPreloadHrefs();
    expect(preloads).toEqual(["/fonts/nunito-latin-700-normal.woff2"]);
    expect(preloads.some((href) => /zen-maru-gothic-japanese/u.test(href))).toBe(false);
    const totalBytes = preloads.reduce((sum, href) => sum + statSync(publicAssetPath(href)).size, 0);
    expect(totalBytes).toBeGreaterThan(0);
    expect(totalBytes).toBeLessThan(MAX_ROOT_FONT_PRELOAD_BYTES);
  });
});
