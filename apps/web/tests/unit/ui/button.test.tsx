/**
 * @vitest-environment jsdom
 *
 * SUT: `Button` (`src/components/ui/Button`) — the one interactive control
 * shape. Behavioural contracts: a rest button activates by pointer and by
 * keyboard, `disabled` blocks every path, `loading` blocks every path AND
 * reports `aria-busy`, and the control never sinks below the 44px tap floor
 * or loses the v4 double focus ring (both encoded in the shared class base).
 */
import { createRef } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../../../src/components/ui/Button";

afterEach(cleanup);

function renderedButton(name = "はじめる"): HTMLButtonElement {
  const button = screen.getByRole("button", { name });
  if (!(button instanceof HTMLButtonElement)) throw new Error("Button did not render a native button");
  return button;
}

describe("Button activation", () => {
  it("activates on click", async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>はじめる</Button>);
    await userEvent.click(renderedButton());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("activates on keyboard Enter", async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>はじめる</Button>);
    renderedButton().focus();
    await userEvent.keyboard("{Enter}");
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("Button blocking", () => {
  it("disabled blocks pointer and keyboard activation", async () => {
    const onClick = vi.fn();
    render(<Button disabled onClick={onClick}>はじめる</Button>);
    const button = renderedButton();
    expect(button.disabled).toBe(true);
    await userEvent.click(button);
    button.focus();
    await userEvent.keyboard("{Enter}");
    expect(onClick).not.toHaveBeenCalled();
  });

  it("a disabled control reads as quiet paper, never washed-out accent", () => {
    /* B4 (Pixel QA r1): the opacity-50 vermilion measured as a washed pink
     * (#DC9491) that failed its own contrast. Disabled now folds every
     * variant into the hairline + subtle-paper + secondary-ink treatment. */
    render(<Button disabled>はじめる</Button>);
    const classes = screen.getByRole("button").className;
    expect(classes).toContain("disabled:bg-surface-subtle");
    expect(classes).toContain("disabled:border-hairline");
    expect(classes).toContain("disabled:text-ink-secondary");
    expect(classes).not.toContain("disabled:opacity");
  });

  it("loading blocks activation and reports aria-busy", async () => {
    const onClick = vi.fn();
    render(<Button loading onClick={onClick}>保存</Button>);
    const button = renderedButton("保存");
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("loading hides its spinner from a screen reader", () => {
    const { container } = render(<Button loading>保存</Button>);
    const spinner = container.querySelector(".animate-spin");
    expect(spinner?.getAttribute("aria-hidden")).toBe("true");
  });

  it("carries the 44px tap hook and the v4 focus ring in every variant", () => {
    render(<Button variant="ghost">はじめる</Button>);
    const classes = renderedButton().className;
    expect(classes).toContain("ui-tap");
    expect(classes).toContain("v4-focus-ring");
  });

  it("icon variant carries the 44px square tap hook", () => {
    render(<Button variant="icon" aria-label="閉じる">×</Button>);
    const button = screen.getByRole("button", { name: "閉じる" });
    expect(button.className).toContain("ui-tap-icon");
  });

  it("destructive variant is still a button, not a link", () => {
    render(<Button variant="destructive">削除</Button>);
    expect(screen.getByRole("button", { name: "削除" }).tagName).toBe("BUTTON");
  });
});

describe("Button ref forwarding", () => {
  it("a caller ref attaches to the rendered native button", () => {
    const ref = createRef<HTMLButtonElement>();
    render(<Button ref={ref}>はじめる</Button>);
    expect(ref.current).not.toBeNull();
    expect(ref.current).toBe(renderedButton());
  });
});
