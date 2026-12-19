import { describe, expect, it } from "vitest";
import chatCss from "../../../src/styles/chat.css?raw";
import globalsCss from "../../../src/styles/globals.css?raw";
import settingsCss from "../../../src/styles/settings.css?raw";
import {
  atRuleBody,
  contrastRatio,
  parseBlockTokens,
  parseTokens,
  ruleDeclaration,
  sharedRuleDeclaration,
  tokenValue,
} from "../stylesheet-probe";

/**
 * Dual-color focus ring tokens and shared `:focus-visible` utility across
 * `globals.css`, `settings.css`, and `chat.css` (WCAG 2.2 SC 2.4.7 & SC 1.4.11).
 */
const dayTokens = parseTokens(globalsCss);
const nightTokens = parseBlockTokens(globalsCss, '[data-theme="night"]');
const NON_TEXT_CONTRAST = 3;

describe("dual-color focus ring tokens", () => {
  it("pairs --color-focus with a high-contrast dark ring in day mode", () => {
    const inner = tokenValue(dayTokens, "--color-focus");
    const outer = tokenValue(dayTokens, "--color-focus-ring");
    expect(contrastRatio(outer, inner)).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST);
    expect(contrastRatio(outer, tokenValue(dayTokens, "--color-bg"))).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST);
    expect(contrastRatio(outer, tokenValue(dayTokens, "--color-card"))).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST);
    expect(contrastRatio(outer, tokenValue(dayTokens, "--color-paper"))).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST);
  });

  it("pairs --color-focus outer ring with a dark inner halo in night mode", () => {
    const outer = tokenValue(dayTokens, "--color-focus");
    const inner = tokenValue(nightTokens, "--color-focus-ring");
    expect(contrastRatio(outer, inner)).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST);
    expect(contrastRatio(outer, tokenValue(nightTokens, "--color-bg"))).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST);
    expect(contrastRatio(outer, tokenValue(nightTokens, "--color-card"))).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST);
    expect(contrastRatio(outer, tokenValue(nightTokens, "--color-paper"))).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST);
    expect(contrastRatio(inner, tokenValue(dayTokens, "--color-primary"))).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST);
    expect(contrastRatio(inner, tokenValue(dayTokens, "--color-gold"))).toBeGreaterThanOrEqual(NON_TEXT_CONTRAST);
  });

  it("flips inner and outer ring roles between day and night themes", () => {
    expect(tokenValue(dayTokens, "--focus-ring-inner")).toBe("var(--color-focus)");
    expect(tokenValue(dayTokens, "--focus-ring-outer")).toBe("var(--color-focus-ring)");
    expect(tokenValue(nightTokens, "--focus-ring-inner")).toBe("var(--color-focus-ring)");
    expect(tokenValue(nightTokens, "--focus-ring-outer")).toBe("var(--color-focus)");
  });
});

describe("shared focus-ring utility and stylesheet consumers", () => {
  it("defines @utility focus-ring with solid outline and contrasting shadow for Forced Colors Mode", () => {
    const body = atRuleBody(globalsCss, "@utility focus-ring");
    expect(body).toContain("outline: 2px solid var(--focus-ring-outer)");
    expect(body).toContain("outline-offset: 2px");
    expect(body).toContain("box-shadow: var(--focus-ring-shadow)");
  });

  it("defines @utility focus-ring-press layering --shadow-press beneath the inner ring", () => {
    const body = atRuleBody(globalsCss, "@utility focus-ring-press");
    expect(body).toContain("outline: 2px solid var(--focus-ring-outer)");
    expect(body).toContain("box-shadow: var(--focus-ring-shadow), var(--shadow-press)");
  });

  it("applies the dual-color focus ring to .skip-link:focus without low-contrast yellow border", () => {
    expect(ruleDeclaration(globalsCss, ".skip-link", "border")).toBe("2px solid var(--color-border)");
    expect(ruleDeclaration(globalsCss, ".skip-link:focus", "outline")).toBe("2px solid var(--focus-ring-outer)");
    expect(ruleDeclaration(globalsCss, ".skip-link:focus", "box-shadow")).toBe("var(--focus-ring-shadow)");
  });

  it("applies the dual-color focus ring to .animal-input-wrapper when its control has keyboard focus", () => {
    const selector = ".animal-input-wrapper:has(.animal-input-control:focus-visible)";
    expect(ruleDeclaration(globalsCss, selector, "outline")).toBe("2px solid var(--focus-ring-outer)");
    expect(ruleDeclaration(globalsCss, selector, "box-shadow")).toContain("var(--focus-ring-shadow)");
  });

  it("applies the dual-color focus ring to settings links and controls", () => {
    const selectors = [
      ".settings-page__back:focus-visible",
      ".settings-page__nav a:focus-visible",
      ".settings-page .animal-switch:focus-visible",
      ".settings-page .animal-select-trigger:focus-visible",
    ];
    for (const selector of selectors) {
      expect(sharedRuleDeclaration(settingsCss, selector, "outline")).toBe("2px solid var(--focus-ring-outer)");
      expect(sharedRuleDeclaration(settingsCss, selector, "box-shadow")).toBe("var(--focus-ring-shadow)");
    }
  });

  it("applies the dual-color focus ring to .turnstile-gate__retry while keeping its 3D ledge", () => {
    expect(ruleDeclaration(chatCss, ".turnstile-gate__retry:focus-visible", "outline"))
      .toBe("2px solid var(--focus-ring-outer)");
    expect(ruleDeclaration(chatCss, ".turnstile-gate__retry:focus-visible", "box-shadow"))
      .toBe("var(--focus-ring-shadow), 0 3px 0 var(--shadow-3d)");
  });
});
