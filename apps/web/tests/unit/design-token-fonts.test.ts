import { describe, expect, it } from "vitest";
import fontsCss from "../../src/styles/fonts.css?raw";
import globalsCss from "../../src/styles/globals.css?raw";
import v4TokensCss from "../../src/styles/v4-tokens.css?raw";
import { parseBlockTokens, parseFontFaces, parseTokens, srcForCodepoint, tokenValue } from "./stylesheet-probe";

const semanticTokens = parseTokens(globalsCss);
const kyotoTokens = parseBlockTokens(v4TokensCss, '[data-palette="torii"]');
const fontFaces = parseFontFaces(fontsCss);

describe("design token font foundation", () => {
  it("vendors every required Zen Maru Gothic subset", () => {
    const zenFaces = fontFaces.filter(({ family }) => family === "Zen Maru Gothic");
    expect(zenFaces.map(({ weight }) => weight)).toEqual([500, 500, 700, 700, 900, 900]);
    expect(zenFaces.map(({ src }) => src)).toEqual([
      'url("/fonts/zen-maru-gothic-japanese-500-normal.woff2") format("woff2")',
      'url("/fonts/zen-maru-gothic-latin-500-normal.woff2") format("woff2")',
      'url("/fonts/zen-maru-gothic-japanese-700-normal.woff2") format("woff2")',
      'url("/fonts/zen-maru-gothic-latin-700-normal.woff2") format("woff2")',
      'url("/fonts/zen-maru-gothic-japanese-900-normal.woff2") format("woff2")',
      'url("/fonts/zen-maru-gothic-latin-900-normal.woff2") format("woff2")',
    ]);
    expect(zenFaces.map(({ unicodeRange }) => unicodeRange === null)).toEqual([
      true, false, true, false, true, false,
    ]);
  });

  it("resolves Japanese and Latin codepoints to the correct Zen Maru subset", () => {
    expect(srcForCodepoint(fontFaces, "Zen Maru Gothic", 500, 0x65e5)).toMatch(/japanese-500/u);
    expect(srcForCodepoint(fontFaces, "Zen Maru Gothic", 500, 0x0041)).toMatch(/latin-500/u);
    expect(srcForCodepoint(fontFaces, "Zen Maru Gothic", 700, 0x65e5)).toMatch(/japanese-700/u);
    expect(srcForCodepoint(fontFaces, "Zen Maru Gothic", 700, 0x0041)).toMatch(/latin-700/u);
  });
});

/* Owner-locked Ryugi typography: two families only — Kyoto Mincho display,
 * Hiragino Sans body — and never a third (mono) face. */
describe("Kyoto typography", () => {
  it("points the app stacks at the two v4 families", () => {
    expect(tokenValue(semanticTokens, "--app-font-display")).toBe("var(--font-display)");
    expect(tokenValue(semanticTokens, "--app-font-body")).toBe("var(--font-body)");
  });

  it("sets display in Hiragino Mincho and body in Hiragino Sans", () => {
    expect(tokenValue(kyotoTokens, "--font-display")).toBe('"Hiragino Mincho ProN", "Shippori Mincho", "YuMincho", "Songti SC", Georgia, serif');
    expect(tokenValue(kyotoTokens, "--font-body")).toBe('"Hiragino Sans", "Noto Sans JP", "PingFang SC", -apple-system, BlinkMacSystemFont, system-ui, sans-serif');
  });

  it("declares no monospace face anywhere", () => {
    expect(tokenValue(kyotoTokens, "--font-mono")).toBe("var(--font-body)");
    expect(`${globalsCss}\n${v4TokensCss}`).not.toMatch(/monospace|Plex Mono/u);
  });
});
