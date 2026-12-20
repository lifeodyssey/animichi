/**
 * @vitest-environment jsdom
 *
 * SUT: `Surface` (`src/components/ui/Surface`) — the flat washi container.
 * Behavioural contracts: children render through, every elevation variant is
 * one ground plus the hairline border (never a shadow), and caller props
 * (role, aria) pass through untouched.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Surface } from "../../../src/components/ui/Surface";

afterEach(cleanup);

describe("Surface", () => {
  it("renders its children", () => {
    render(<Surface>宇治川沿い</Surface>);
    expect(screen.getByText("宇治川沿い")).toBeTruthy();
  });

  it("every variant carries the hairline border and no shadow", () => {
    for (const variant of ["washi", "paper", "subtle"] as const) {
      const { container, unmount } = render(<Surface variant={variant}>x</Surface>);
      const surface = container.firstElementChild;
      expect(surface?.className).toContain("border-hairline");
      expect(surface?.className).not.toContain("shadow");
      unmount();
    }
  });

  it("washi elevation is the page paper ground", () => {
    const { container } = render(<Surface variant="washi">x</Surface>);
    expect(container.firstElementChild?.className).toContain("bg-washi");
  });

  it("paper elevation is the raised surface", () => {
    const { container } = render(<Surface variant="paper">x</Surface>);
    expect(container.firstElementChild?.className).toContain("bg-surface");
  });

  it("subtle elevation is the recessed ground", () => {
    const { container } = render(<Surface variant="subtle">x</Surface>);
    expect(container.firstElementChild?.className).toContain("bg-surface-subtle");
  });

  it("passes caller props through", () => {
    render(<Surface role="region" aria-label="旅程">x</Surface>);
    expect(screen.getByRole("region", { name: "旅程" })).toBeTruthy();
  });
});
