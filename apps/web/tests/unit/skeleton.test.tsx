/**
 * @vitest-environment jsdom
 *
 * SUT: `Skeleton` (`src/lib/Skeleton`) — the one placeholder block, and the two
 * contracts every caller inherits from it: a placeholder is hidden from a
 * screen reader, and a reduced-motion reader keeps the block without the
 * breathing.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, assert, describe, expect, it } from "vitest";
import { Skeleton } from "../../src/lib/Skeleton";

afterEach(cleanup);

const GLOBALS_CSS = readFileSync(resolve(process.cwd(), "src/styles/globals.css"), "utf8");

/** The block a case rendered, read through the DOM: `Skeleton` renders nothing
 * an accessible query could find, which is the first contract itself. The
 * assertion is what narrows `querySelector`'s `Element | null` to an `Element`. */
function rendered(container: HTMLElement): Element {
  const block = container.querySelector('[data-slot="skeleton"]');
  assert(block !== null, "Skeleton rendered no block");
  return block;
}

describe("Skeleton", () => {
  it("is invisible to a screen reader: a placeholder has nothing to read out", () => {
    const { container } = render(<Skeleton />);
    expect(rendered(container).getAttribute("aria-hidden")).toBe("true");
    // Nothing in the document is exposed under a role a reader could land on.
    expect(container.querySelectorAll("[role]")).toHaveLength(0);
  });

  it("carries the shadcn slot name and the caller's own size on the same token ground", () => {
    const { container } = render(<Skeleton className="h-4 w-2/3" />);
    const block = rendered(container);
    expect(block.className).toContain("bg-muted");
    expect(block.className).toContain("h-4");
    expect(block.className).toContain("w-2/3");
  });

  /**
   * A corner is the caller's to choose and the only one on the element: two
   * equal-specificity radius classes are decided by the order the stylesheet
   * emits them, not by the order they are written in `className`, so a default
   * baked in here would silently beat every caller's. This repository has no
   * `cn`/tailwind-merge to resolve the collision.
   */
  it("leaves the corner to its caller: one radius class, the caller's", () => {
    const { container } = render(<Skeleton className="rounded-full" />);
    const corners = [...rendered(container).className.split(/\s+/u)].filter((name) => name.startsWith("rounded"));
    expect(corners).toEqual(["rounded-full"]);
  });

  /**
   * The semantic token is what keeps a placeholder legible in both palettes:
   * `globals.css` declares `--color-muted` for day (#e8ddc8) and night
   * (#362c1e). A hardcoded grey would be the same block in one palette and
   * invisible in the other.
   */
  it("takes its ground from the semantic token, never a literal colour", () => {
    const { container } = render(<Skeleton />);
    expect(rendered(container).className).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|oklch\(/u);
    expect(GLOBALS_CSS).toMatch(/--color-muted: #e8ddc8/u);
    expect(GLOBALS_CSS).toMatch(/--color-muted: #362c1e/u);
  });

  /**
   * `globals.css`'s reduced-motion block neutralises scroll behaviour and a
   * named list of components — it is not a blanket `animation: none`. So a
   * generic pulse needs its own switch-off, or a reduced-motion reader gets
   * motion the sheet promised not to run.
   */
  it("stills its pulse for a reduced-motion reader, keeping the block", () => {
    const { container } = render(<Skeleton />);
    const className = rendered(container).className;
    expect(className).toContain("motion-safe:animate-pulse");
    expect(className).toContain("motion-reduce:animate-none");
    // The sheet's own block: a named list, not a wildcard animation kill.
    expect(GLOBALS_CSS).toMatch(/@media \(prefers-reduced-motion: reduce\)/u);
    expect(GLOBALS_CSS).not.toMatch(/prefers-reduced-motion: reduce\) \{\s*\*[^}]*animation: none/u);
  });
});
