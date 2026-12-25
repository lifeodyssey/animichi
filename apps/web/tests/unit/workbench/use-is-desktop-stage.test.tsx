/**
 * @vitest-environment jsdom
 *
 * SUT: `useIsDesktopStage` — the viewport fold probe. With matchMedia wired
 * it answers the media state live; without the API at all it stays desktop
 * (the wide posture is the safe server-side default) and subscribing is a
 * no-op rather than a crash.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useIsDesktopStage } from "../../../src/components/workbench/workbench-stage";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stubMatchMedia(matches: boolean): void {
  vi.stubGlobal("matchMedia", undefined);
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({ matches, addEventListener: () => undefined, removeEventListener: () => undefined }),
  });
}

describe("useIsDesktopStage", () => {
  it("answers false below the fold and true at desktop width", () => {
    stubMatchMedia(true);
    expect(renderHook(() => useIsDesktopStage()).result.current).toBe(false);
    cleanup();
    stubMatchMedia(false);
    expect(renderHook(() => useIsDesktopStage()).result.current).toBe(true);
  });

  it("stays desktop when matchMedia is unavailable entirely", () => {
    vi.stubGlobal("matchMedia", undefined);
    Object.defineProperty(window, "matchMedia", { configurable: true, value: undefined });
    const hook = renderHook(() => useIsDesktopStage());
    expect(hook.result.current).toBe(true);
    hook.unmount();
  });
});
