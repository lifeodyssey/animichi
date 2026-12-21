/**
 * @vitest-environment jsdom
 *
 * SUT: `UndoBanner` (`src/components/ui/UndoBanner`) — the 6-second undo bar.
 * Behavioural contracts: it announces itself through a polite status region,
 * the fuse drains over exactly the undo window, Undo reaches the caller, and
 * expiry fires exactly once when the window closes — never twice, never on
 * unmount.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNDO_WINDOW_MS, UndoBanner, usePressUndo } from "../../../src/components/ui/UndoBanner";

afterEach(cleanup);

function renderBanner(overrides?: Partial<Parameters<typeof UndoBanner>[0]>) {
  const onUndo = vi.fn();
  const onExpire = vi.fn();
  render(<UndoBanner message="「宇治橋」を外しました" onUndo={onUndo} onExpire={onExpire} {...overrides} />);
  return { onUndo, onExpire };
}

describe("UndoBanner", () => {
  beforeEach(() => { vi.useRealTimers(); });

  it("announces itself through a polite status region", () => {
    renderBanner();
    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.textContent).toContain("「宇治橋」を外しました");
  });

  it("the fuse drains over the full undo window", () => {
    const { container } = render(<UndoBanner message="x" onUndo={vi.fn()} onExpire={vi.fn()} />);
    const fuse = container.querySelector(".ui-undo-countdown");
    expect(fuse instanceof HTMLElement ? fuse.style.animationDuration : "").toBe(`${String(UNDO_WINDOW_MS)}ms`);
  });

  it("Undo reaches the caller", async () => {
    const { onUndo } = renderBanner();
    await userEvent.click(screen.getByRole("button", { name: "元に戻す" }));
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it("expiry fires exactly once when the window closes", () => {
    vi.useFakeTimers();
    const { onExpire } = renderBanner({ windowMs: 100 });
    act(() => { vi.advanceTimersByTime(99); });
    expect(onExpire).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(onExpire).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(500); });
    expect(onExpire).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("unmounting inside the window never expires", () => {
    vi.useFakeTimers();
    const onExpire = vi.fn();
    const { unmount } = render(<UndoBanner message="x" onUndo={vi.fn()} onExpire={onExpire} windowMs={100} />);
    unmount();
    act(() => { vi.advanceTimersByTime(200); });
    expect(onExpire).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe("UndoBanner mutual exclusivity", () => {
  it("an undo press settles the banner: expiry can never fire afterwards", () => {
    vi.useFakeTimers();
    const { onUndo, onExpire } = renderBanner({ windowMs: 100 });
    fireEvent.click(screen.getByRole("button", { name: "元に戻す" }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(500); });
    expect(onExpire).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "元に戻す" })).toHaveProperty("disabled", true);
    vi.useRealTimers();
  });

  it("expiry settles the banner: undo can never fire afterwards", () => {
    vi.useFakeTimers();
    const { onUndo, onExpire } = renderBanner({ windowMs: 100 });
    act(() => { vi.advanceTimersByTime(100); });
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "元に戻す" })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: "元に戻す" }));
    expect(onUndo).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("a re-render with a fresh onExpire identity keeps the original schedule", () => {
    vi.useFakeTimers();
    const firstExpire = vi.fn();
    const secondExpire = vi.fn();
    const { rerender } = render(<UndoBanner message="x" onUndo={vi.fn()} onExpire={firstExpire} windowMs={100} />);
    act(() => { vi.advanceTimersByTime(50); });
    rerender(<UndoBanner message="x" onUndo={vi.fn()} onExpire={secondExpire} windowMs={100} />);
    act(() => { vi.advanceTimersByTime(50); });
    expect(secondExpire).toHaveBeenCalledTimes(1);
    expect(firstExpire).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe("UndoBanner disabled (host surface disabled)", () => {
  it("the undo button is disabled and a click never reaches the caller", () => {
    const { onUndo } = renderBanner({ disabled: true });
    const undo = screen.getByRole("button", { name: "元に戻す" });
    expect(undo.getAttribute("disabled")).not.toBeNull();
    fireEvent.click(undo);
    expect(onUndo).not.toHaveBeenCalled();
  });

  it("an open banner without the disabled prop still undoes", async () => {
    const { onUndo } = renderBanner();
    await userEvent.click(screen.getByRole("button", { name: "元に戻す" }));
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it("the window still expires while disabled, ending the countdown honestly", () => {
    vi.useFakeTimers();
    const { onExpire } = renderBanner({ disabled: true, windowMs: 100 });
    act(() => { vi.advanceTimersByTime(100); });
    expect(onExpire).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

describe("usePressUndo guard branches", () => {
  it("the disabled guard returns before settling or calling back", () => {
    const settled: string[] = [];
    const calls: number[] = [];
    const press = usePressUndo(true, (next) => { settled.push(next); }, { current: () => { calls.push(1); } });
    press();
    expect(settled).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("the enabled path settles undone and calls back exactly once", () => {
    const settled: string[] = [];
    const calls: number[] = [];
    const press = usePressUndo(false, (next) => { settled.push(next); }, { current: () => { calls.push(1); } });
    press();
    expect(settled).toEqual(["undone"]);
    expect(calls).toEqual([1]);
  });
});
