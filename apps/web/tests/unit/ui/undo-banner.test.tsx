/**
 * @vitest-environment jsdom
 *
 * SUT: `UndoBanner` (`src/components/ui/UndoBanner`) — the 6-second undo bar.
 * Behavioural contracts: it announces itself through a polite status region,
 * the fuse drains over exactly the undo window, Undo reaches the caller, and
 * expiry fires exactly once when the window closes — never twice, never on
 * unmount.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNDO_WINDOW_MS, UndoBanner } from "../../../src/components/ui/UndoBanner";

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
