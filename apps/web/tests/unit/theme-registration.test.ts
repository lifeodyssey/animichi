import { describe, expect, it } from "vitest";
import globalsCss from "../../src/styles/globals.css?raw";
import v4TokensCss from "../../src/styles/v4-tokens.css?raw";
import { atRuleBody, parseBlockTokens, parseTokens } from "./stylesheet-probe";

const rootTokens = parseTokens(globalsCss);
const themeTokens = parseBlockTokens(globalsCss, "@theme inline");

/** Semantic Tailwind utilities only exist once the tokens are registered. */
describe("Tailwind theme registration", () => {
  it("registers every :root colour token under the --color-* namespace", () => {
    const colours = Object.keys(rootTokens).filter((name) => name.startsWith("--color-"));
    /* The legacy ramp shrinks as its surfaces are redesigned; 30 remain
     * after the floor, border and scrim moved to the v4 layer. */
    expect(colours.length).toBeGreaterThanOrEqual(30);
    for (const name of colours) expect(themeTokens[name]).toBe(`var(${name})`);
  });

  it("aliases the app font stacks onto the --font-* namespace", () => {
    expect(themeTokens["--font-display"]).toBe("var(--app-font-display)");
    expect(themeTokens["--font-body"]).toBe("var(--app-font-body)");
  });

  it("keeps the shadow tokens out of the theme, they are not shadow values", () => {
    expect(themeTokens["--shadow-3d"]).toBeUndefined();
    expect(themeTokens["--shadow-press"]).toBeUndefined();
    expect(themeTokens["--font-mono"]).toBeUndefined();
  });

  it("layers the element defaults so page utilities can win over them", () => {
    expect(atRuleBody(globalsCss, "@layer base")).toContain("a {");
  });
});

const kyotoLight = parseBlockTokens(v4TokensCss, '[data-palette="torii"]');
const kyotoDark = parseBlockTokens(v4TokensCss, '[data-appearance="dark"]');
const kyotoTheme = parseBlockTokens(v4TokensCss, "@theme inline");

/* The page floor, the operable border and the scrim have ONE definition —
 * the owner-locked Ryugi value in v4-tokens.css — never a legacy shadow. */
describe("v4 京都和紙 token ownership", () => {
  it("leaves the floor, border and scrim to the v4 layer", () => {
    for (const name of ["--color-bg", "--color-border", "--color-overlay"]) expect(rootTokens[name]).toBeUndefined();
    expect([kyotoLight["--color-bg"], kyotoLight["--color-border"], kyotoLight["--color-overlay"]]).toEqual(["oklch(0.988 0.004 82)", "oklch(0.205 0.005 80 / 0.11)", "oklch(0.16 0.005 80 / 0.42)"]);
  });

  it("locks the Inari vermilion at L=0.52 by day and L=0.735 by night", () => {
    expect(kyotoLight["--color-accent"]).toBe("oklch(0.52 0.18 28)");
    expect(kyotoDark["--color-accent"]).toBe("oklch(0.735 0.143 28)");
  });

  it("registers the glass, fill and shadow utilities the shell paints with", () => {
    expect([kyotoTheme["--color-glass"], kyotoTheme["--color-glass-border"], kyotoTheme["--color-fill"]]).toEqual(["var(--color-glass)", "var(--color-glass-border)", "var(--color-fill)"]);
    expect([kyotoTheme["--shadow-bar"], kyotoTheme["--font-sans"]]).toEqual(["var(--shadow-bar)", "var(--font-body)"]);
  });
});
