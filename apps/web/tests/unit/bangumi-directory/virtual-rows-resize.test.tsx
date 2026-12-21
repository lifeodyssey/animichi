/**
 * @vitest-environment jsdom
 *
 * SUT: the viewport re-measurement of `useVirtualRows` — the ResizeObserver
 * subscription and the no-observer fallback. Split out of
 * hooks-and-seo-branches so both files stay inside the 200-line ceiling.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useVirtualRows } from "../../../src/features/bangumi-directory/use-virtual-rows";

afterEach(cleanup);

function HookProbe({ rows }: Readonly<{ rows: number }>) {
  const binding = useVirtualRows(rows);
  return (
    <div>
      <span data-testid="window-end">{String(binding.window.endIndex)}</span>
      <div ref={binding.containerRef} data-testid="scroller" onScroll={binding.onScroll} />
    </div>
  );
}

describe("useVirtualRows — resize re-measurement", () => {
  it("a ResizeObserver-driven viewport change re-derives the window without a scroll", async () => {
    const callbacks: ResizeObserverCallback[] = [];
    class FakeResizeObserver {
      constructor(callback: ResizeObserverCallback) { callbacks.push(callback); }
      observe(): void { /* the test drives the callback directly */ }
      unobserve(): void { /* noop */ }
      disconnect(): void { /* noop */ }
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    Object.defineProperty(HTMLDivElement.prototype, "clientHeight", { value: 560, configurable: true });
    try {
      render(<HookProbe rows={200} />);
      expect(Number(screen.getByTestId("window-end").textContent)).toBe(14);
      // the container doubles its height: the window must widen on the callback alone
      Object.defineProperty(HTMLDivElement.prototype, "clientHeight", { value: 1120, configurable: true });
      const observer = callbacks[0];
      if (observer === undefined) throw new Error("no observer registered");
      observer([], {} as ResizeObserver);
      await waitFor(() => {
        expect(Number(screen.getByTestId("window-end").textContent)).toBe(24);
      });
    } finally {
      delete (HTMLDivElement.prototype as { clientHeight?: number }).clientHeight;
      vi.unstubAllGlobals();
    }
  });
});

describe("useVirtualRows — platforms without ResizeObserver", () => {
  it("the one-shot measurement still feeds the window when no observer exists", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    Object.defineProperty(HTMLDivElement.prototype, "clientHeight", { value: 560, configurable: true });
    try {
      render(<HookProbe rows={200} />);
      expect(Number(screen.getByTestId("window-end").textContent)).toBe(14);
    } finally {
      delete (HTMLDivElement.prototype as { clientHeight?: number }).clientHeight;
      vi.unstubAllGlobals();
    }
  });
});
