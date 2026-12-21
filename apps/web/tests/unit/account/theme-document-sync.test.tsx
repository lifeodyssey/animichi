/**
 * @vitest-environment jsdom
 *
 * SUT: `useThemeDocumentSync` (`src/features/config/lib/theme-hooks`) — the
 * document-level OS-theme listener the root route owns (Devin r4 thread 6).
 * The behavioral contract: a `system` appearance keeps following the OS even
 * after the surface that wrote the preference (the settings dialog, modeled
 * here by `useThemeSwitcher`) has unmounted — because the root listener
 * re-reads the stored preference at every flip instead of capturing one.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useThemeDocumentSync, useThemeSwitcher } from "../../../src/features/config/lib/theme-hooks";

interface MediaQueryStub {
  matches: boolean;
  media: string;
  listeners: ((event: unknown) => void)[];
  addEventListener: (type: string, listener: (event: unknown) => void) => void;
  removeEventListener: (type: string, listener: (event: unknown) => void) => void;
}

function makeQuery(matches: boolean): MediaQueryStub {
  const query: MediaQueryStub = {
    matches,
    media: "(prefers-color-scheme: dark)",
    listeners: [],
    addEventListener: (_type, listener) => { query.listeners.push(listener); },
    removeEventListener: (_type, listener) => { query.listeners = query.listeners.filter((item) => item !== listener); },
  };
  return query;
}

let activeQuery: MediaQueryStub;

beforeEach(() => {
  window.localStorage.clear();
  activeQuery = makeQuery(false);
  vi.stubGlobal("matchMedia", vi.fn().mockImplementation(() => activeQuery));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.palette;
  delete document.documentElement.dataset.appearance;
  delete document.documentElement.dataset.theme;
});

function flipOsScheme(matches: boolean): void {
  activeQuery.matches = matches;
  for (const listener of [...activeQuery.listeners]) act(() => { listener({}); });
}

describe("useThemeDocumentSync — the root-owned OS listener", () => {
  it("stamps the stored preference on mount and follows the OS under a system appearance", () => {
    renderHook(() => { useThemeDocumentSync(); });
    expect(document.documentElement.dataset.palette).toBe("torii");
    expect(document.documentElement.dataset.theme).toBe("day");
    flipOsScheme(true);
    expect(document.documentElement.dataset.appearance).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("night");
    flipOsScheme(false);
    expect(document.documentElement.dataset.appearance).toBeUndefined();
    expect(document.documentElement.dataset.theme).toBe("day");
  });

  it("keeps following the OS after the surface that wrote the preference unmounts", () => {
    /* The exact regression thread 6 reported: the listener used to live inside
     * the settings host, so closing /settings unmounted it. Here the writer
     * mounts, writes a system preference, and unmounts — the root listener is
     * what must keep the document live. */
    const root = renderHook(() => { useThemeDocumentSync(); });
    const writer = renderHook(() => useThemeSwitcher());
    act(() => { writer.result.current.setAppearance("system"); });
    expect(document.documentElement.dataset.theme).toBe("day");
    writer.unmount();
    flipOsScheme(true);
    expect(document.documentElement.dataset.appearance).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("night");
    root.unmount();
  });

  it("a fixed dark or light preference never flips with the OS", () => {
    const writer = renderHook(() => useThemeSwitcher());
    renderHook(() => { useThemeDocumentSync(); });
    act(() => { writer.result.current.setAppearance("dark"); });
    flipOsScheme(false);
    expect(document.documentElement.dataset.appearance).toBe("dark");
    act(() => { writer.result.current.setAppearance("light"); });
    flipOsScheme(true);
    expect(document.documentElement.dataset.appearance).toBeUndefined();
  });
});
