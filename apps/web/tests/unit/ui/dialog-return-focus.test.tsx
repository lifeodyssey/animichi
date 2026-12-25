/**
 * @vitest-environment jsdom
 *
 * SUT: `Dialog` (`src/components/ui/Dialog`) opened WITHOUT a `trigger` —
 * the controlled posture `SettingsDialog` and `DeferredAuthDrawer` use, where
 * an external button flips `open`. WCAG 2.4.3: closing returns focus to the
 * element that opened it, never to `<body>`. Also pins the scroll-fade
 * contract: the bottom mask shows only while the body overflows AND the
 * reader has not reached the bottom.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StrictMode, useState } from "react";
import { Dialog } from "../../../src/components/ui/Dialog";

afterEach(cleanup);

function ExternallyOpenedDialog() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => { setOpen(true); }}>設定を開く</button>
      <Dialog open={open} onOpenChange={setOpen} title="設定">設定の本文</Dialog>
    </>
  );
}

async function openFromExternalButton(): Promise<HTMLElement> {
  render(<ExternallyOpenedDialog />);
  const opener = screen.getByRole("button", { name: "設定を開く" });
  await userEvent.click(opener);
  await screen.findByRole("dialog");
  return opener;
}

describe("Dialog without a trigger", () => {
  it("opens with focus inside the panel, not on the close control", async () => {
    await openFromExternalButton();
    const dialog = screen.getByRole("dialog");
    await waitFor(() => { expect(dialog.contains(document.activeElement)).toBe(true); });
    expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "閉じる" }));
  });

  it("Escape returns focus to the external opener", async () => {
    const opener = await openFromExternalButton();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => { expect(screen.queryByRole("dialog")).toBeNull(); });
    await waitFor(() => { expect(document.activeElement).toBe(opener); });
  });

  /* StrictMode re-runs the capture effect after the scrollport already holds
   * focus: the second run must not record the scrollport as the opener (the
   * dev server returned focus to <body> from the shell's settings triggers). */
  it("Escape returns focus to the opener under StrictMode's double effects", async () => {
    render(<StrictMode><ExternallyOpenedDialog /></StrictMode>);
    const opener = screen.getByRole("button", { name: "設定を開く" });
    await userEvent.click(opener);
    await screen.findByRole("dialog");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => { expect(screen.queryByRole("dialog")).toBeNull(); });
    await waitFor(() => { expect(document.activeElement).toBe(opener); });
  });

  it("the close control returns focus to the external opener", async () => {
    const opener = await openFromExternalButton();
    await userEvent.click(screen.getByRole("button", { name: "閉じる" }));
    await waitFor(() => { expect(screen.queryByRole("dialog")).toBeNull(); });
    await waitFor(() => { expect(document.activeElement).toBe(opener); });
  });

  it("the focusable scrollport never paints a default outline", async () => {
    await openFromExternalButton();
    const port = document.querySelector(".overflow-y-auto");
    expect(port?.getAttribute("tabindex")).toBe("-1");
    expect(port?.className.split(" ")).toEqual(expect.arrayContaining(["outline-none", "focus:outline-none"]));
  });
});

function pinMetric(name: "scrollHeight" | "clientHeight" | "scrollTop", value: number): () => void {
  const real = Object.getOwnPropertyDescriptor(Element.prototype, name);
  Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get() { return value; } });
  return () => {
    Reflect.deleteProperty(HTMLElement.prototype, name);
    if (real === undefined) return;
    Object.defineProperty(Element.prototype, name, real);
  };
}

describe("Dialog scroll observer", () => {
  it("keeps one ResizeObserver and observation set across re-renders", async () => {
    let constructed = 0;
    let observed = 0;
    let disconnected = 0;
    class CountingObserver {
      constructor() { constructed += 1; }
      observe(): void { observed += 1; }
      unobserve(): void { /* noop */ }
      disconnect(): void { disconnected += 1; }
    }
    vi.stubGlobal("ResizeObserver", CountingObserver);
    try {
      const { rerender } = render(<Dialog open onOpenChange={() => undefined} title="設定">本文</Dialog>);
      await screen.findByRole("dialog");
      const firstObserved = observed;
      rerender(<Dialog open onOpenChange={() => undefined} title="設定">更新した本文</Dialog>);
      await screen.findByText("更新した本文");
      expect(constructed).toBe(1);
      expect(observed).toBe(firstObserved);
      expect(disconnected).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Dialog scroll padding", () => {
  it("an overflowing body scrolled to its bottom keeps clean scroll padding with no fade washout", async () => {
    const restores = [pinMetric("scrollHeight", 1000), pinMetric("clientHeight", 100), pinMetric("scrollTop", 900)];
    try {
      render(<Dialog open onOpenChange={() => undefined} title="設定">本文</Dialog>);
      await screen.findByRole("dialog");
      const port = document.querySelector(".overflow-y-auto");
      await waitFor(() => { expect(port?.className.includes("pb-3")).toBe(true); });
      expect(port?.className.includes("mask-image")).toBe(false);
    } finally {
      for (const restore of restores) restore();
    }
  });
});
