import { describe, expect, it } from "vitest";
import css from "../../../src/styles/route-detail.css?raw";
import { ruleDeclaration } from "../stylesheet-probe";

/**
 * The route-detail skin against the design-sync canvas ("路线详情 状态总览.html")
 * and the six shared visual languages (chat-visual-restore/task.md §4).
 */
describe("§4.1 card language", () => {
  it("inherits the plane from card-plane.css rather than restating it", () => {
    expect(css).not.toContain("\n.route-card {");
    expect(css).not.toContain("@keyframes route-card-pop");
  });
});

describe("§4.3 pill labels", () => {
  it("keeps pills round, heavy and unbreakable", () => {
    expect(ruleDeclaration(css, ".route-pill", "border-radius")).toBe("50px");
    expect(ruleDeclaration(css, ".route-pill", "font-weight")).toBe("900");
    expect(ruleDeclaration(css, ".route-pill", "white-space")).toBe("nowrap");
    expect(ruleDeclaration(css, ".route-pill", "padding")).toBe("3px 10px");
    expect(ruleDeclaration(css, ".route-pill", "font-size")).toBe("11.5px");
  });

  it("labels the gold fact with the TINT, not a solid ground under a ledge", () => {
    expect(ruleDeclaration(css, ".route-pill--gold", "background")).toBe("var(--color-gold-soft)");
    expect(ruleDeclaration(css, ".route-pill--gold", "color")).toBe("var(--color-gold-fg)");
    expect(ruleDeclaration(css, ".route-pill--gold", "box-shadow")).toBeNull();
  });

  it("keeps no feature-local copy of the gold ink or the gold ledge", () => {
    expect(css).not.toContain("--route-gold-ink");
    expect(css).not.toContain("--route-gold-deep");
  });

  it("renders the today gold bar as a pressable soft-gold pill (spec §1)", () => {
    expect(ruleDeclaration(css, ".route-goldbar", "border")).toBe("2px solid var(--color-gold)");
    expect(ruleDeclaration(css, ".route-goldbar", "background")).toBe("var(--color-gold-soft)");
    // The press step itself is press-3d.css's (see press-3d-css.test.ts); this
    // sheet keeps only the gold ground, the gold line, and the gold ledge.
    expect(ruleDeclaration(css, ".route-goldbar", "--press-ledge")).toBe("var(--color-gold-deep)");
    expect(ruleDeclaration(css, ".route-goldbar", "box-shadow")).toBeNull();
  });
});

describe("§4.6 reduced motion", () => {
  it("stills the page for prefers-reduced-motion", () => {
    const block = /@media \(prefers-reduced-motion: reduce\) \{([\S\s]*)\}/u.exec(css)?.[1] ?? "";
    expect(block).toContain("animation: none");
    expect(block).toContain(".route-card");
  });
});

describe("the skin borrows every colour", () => {
  it("keeps no RGB literal", () => {
    expect(css).not.toMatch(/rgba?\(/u);
  });
});
