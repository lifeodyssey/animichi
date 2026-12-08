import { describe, expect, it } from "vitest";
import css from "../../src/styles/globals.css?raw";
import { ruleDeclaration } from "./stylesheet-probe";

/**
 * SUT: the shared `.app-shell.hero` shell of the error, 404 and sign-in pages
 * (`src/styles/globals.css`). Both classes sit on one element, so its own 720px
 * box must centre itself, and its rows must pack in the middle of the 100vh grid
 * instead of spreading to the top and the bottom. The layout itself is measured in
 * a real browser by `e2e/web-route-sign-in.spec.ts`.
 */
describe(".hero shell", () => {
  it("centres its own column in the window", () => {
    expect(ruleDeclaration(css, ".hero", "margin-inline")).toBe("auto");
    expect(ruleDeclaration(css, ".hero", "max-width")).toBe("720px");
  });

  it("packs its rows in the middle instead of stretching them apart", () => {
    expect(ruleDeclaration(css, ".hero", "align-content")).toBe("center");
  });
});

describe("body ground", () => {
  it("does not tile the top glows below a short page", () => {
    const ground = ruleDeclaration(css, "body", "background") ?? "";
    expect(ground.match(/radial-gradient\([^)]*\)[^,]*?no-repeat/g)).toHaveLength(2);
  });
});
