/**
 * @vitest-environment jsdom
 *
 * `useThemeSwitcher` behavior (FE-T3C): the mount adopts the stored v2
 * document or the migrated legacy string exactly once, the setters persist
 * through the adapter and stamp the exact attribute contract, and a `system`
 * appearance re-resolves live when the OS scheme flips. The suite pins the
 * deterministic clock so nothing depends on wall time.
 */
import { act, renderHook, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useThemeSwitcher } from "../../../src/features/config/lib/theme-hooks";
import { THEME_STORAGE_KEY } from "../../../src/features/config/lib/theme-storage";

const FIXED_NOW = 1_750_000_000_000;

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
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FIXED_NOW);
  window.localStorage.clear();
  activeQuery = makeQuery(false);
  vi.stubGlobal("matchMedia", vi.fn().mockImplementation(() => activeQuery));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.palette;
  delete document.documentElement.dataset.appearance;
  delete document.documentElement.dataset.theme;
});

function flipOsScheme(matches: boolean): void {
  activeQuery.matches = matches;
  for (const listener of [...activeQuery.listeners]) listener({});
}

describe("useThemeSwitcher adoption", () => {
  it("adopts the stored v2 document once on mount and stamps its attributes", () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify({ palette: "sora", appearance: "dark" }));
    const { result } = renderHook(() => useThemeSwitcher());
    expect(result.current.preference).toEqual({ palette: "sora", appearance: "dark" });
    expect(document.documentElement.dataset.palette).toBe("sora");
    expect(document.documentElement.dataset.appearance).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("night");
  });

  it("adopts the migrated legacy night string as a dark torii preference", () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, "night");
    const { result } = renderHook(() => useThemeSwitcher());
    expect(result.current.preference).toEqual({ palette: "torii", appearance: "dark" });
  });

  it("starts at the torii/system defaults with nothing stored", () => {
    const { result } = renderHook(() => useThemeSwitcher());
    expect(result.current.preference).toEqual({ palette: "torii", appearance: "system" });
  });
});

describe("useThemeSwitcher switching", () => {
  it("persists and stamps a palette switch without touching the appearance", () => {
    const { result } = renderHook(() => useThemeSwitcher());
    act(() => { result.current.setPalette("shinryoku"); });
    expect(result.current.preference.palette).toBe("shinryoku");
    expect(JSON.parse(window.localStorage.getItem(THEME_STORAGE_KEY) ?? "{}")).toMatchObject({ palette: "shinryoku", appearance: "system" });
    expect(document.documentElement.dataset.palette).toBe("shinryoku");
  });

  it("persists and stamps an appearance switch, clearing dark on a light flip", () => {
    const { result } = renderHook(() => useThemeSwitcher());
    act(() => { result.current.setAppearance("dark"); });
    expect(document.documentElement.dataset.appearance).toBe("dark");
    act(() => { result.current.setAppearance("light"); });
    expect(document.documentElement.dataset.appearance).toBeUndefined();
    expect(document.documentElement.dataset.theme).toBe("day");
  });

  it("never rereads storage after mount: a write is never oscillated back", () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify({ palette: "sora", appearance: "light" }));
    const { result } = renderHook(() => useThemeSwitcher());
    act(() => { result.current.setPalette("shinryoku"); });
    expect(result.current.preference.palette).toBe("shinryoku");
    expect(document.documentElement.dataset.palette).toBe("shinryoku");
  });
});

describe("useThemeSwitcher live system resolution", () => {
  it("re-resolves the attributes when the OS scheme flips under system", () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify({ palette: "torii", appearance: "system" }));
    renderHook(() => useThemeSwitcher());
    expect(document.documentElement.dataset.appearance).toBeUndefined();
    act(() => { flipOsScheme(true); });
    expect(document.documentElement.dataset.appearance).toBe("dark");
    act(() => { flipOsScheme(false); });
    expect(document.documentElement.dataset.appearance).toBeUndefined();
  });

  it("detaches the OS listener on unmount", () => {
    const { unmount } = renderHook(() => useThemeSwitcher());
    unmount();
    flipOsScheme(true);
    expect(document.documentElement.dataset.appearance).toBeUndefined();
  });
});
