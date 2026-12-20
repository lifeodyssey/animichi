/**
 * SUT: `cn()` (src/lib/utils.ts) — the one class-composition utility. It
 * must join conditional classes like clsx AND resolve conflicting Tailwind
 * utilities by keeping the last one, so callers never write template-literal
 * ternaries.
 *
 * test-type: unit.
 */

import { describe, expect, it } from "vitest";
import { cn } from "../../src/lib/utils";

describe("cn", () => {
  it("joins plain classes in order", () => {
    expect(cn("bg-washi", "text-ink")).toBe("bg-washi text-ink");
  });

  it("drops falsy conditionals and keeps object keys that are true", () => {
    const flags = { collapsed: true, railOpen: false };
    expect(cn("base", flags.collapsed && "w-0", { "bg-inari": flags.collapsed, "text-ink": flags.railOpen })).toBe("base w-0 bg-inari");
  });

  it("keeps the last of two conflicting utilities", () => {
    expect(cn("p-2", "p-4")).toBe("p-4");
    expect(cn("bg-washi", "bg-surface")).toBe("bg-surface");
  });

  it("keeps non-conflicting utilities from both operands", () => {
    const classes = cn("p-2 text-ink", "p-4 bg-washi");
    expect(classes).not.toContain("p-2");
    expect(classes).toContain("p-4");
    expect(classes).toContain("text-ink");
    expect(classes).toContain("bg-washi");
  });

  it("flattens arrays the way clsx does", () => {
    expect(cn(["bg-washi", ["text-ink"]])).toBe("bg-washi text-ink");
  });

  it("returns an empty string for no truthy input", () => {
    expect(cn()).toBe("");
    expect(cn(false, undefined, null)).toBe("");
  });
});
