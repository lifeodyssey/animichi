/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_THEME_PREFERENCE,
  listenSystemScheme,
  THEME_STORAGE_KEY,
  applyThemeAttributes,
  isThemeAppearance,
  isThemePalette,
  readStoredThemePreference,
  readThemePreference,
  resolveAppearance,
  systemAppearanceIsDark,
  writeThemePreference,
} from "../../../src/features/config/lib/theme-storage";

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  delete document.documentElement.dataset.palette;
  delete document.documentElement.dataset.appearance;
  delete document.documentElement.dataset.theme;
});

describe("theme storage adapter (the only localStorage owner for the v4 theme)", () => {
  it("reads nothing when no preference is stored", () => {
    expect(readStoredThemePreference()).toBeNull();
    expect(readThemePreference()).toEqual(DEFAULT_THEME_PREFERENCE);
  });

  it("round-trips the palette + appearance document under the single key", () => {
    writeThemePreference({ palette: "sora", appearance: "dark" });
    expect(readStoredThemePreference()).toEqual({ palette: "sora", appearance: "dark" });
  });

  it("migrates the legacy day/night strings forward instead of rejecting them", () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, "night");
    expect(readStoredThemePreference()).toEqual({ palette: "torii", appearance: "dark" });
    window.localStorage.setItem(THEME_STORAGE_KEY, "day");
    expect(readStoredThemePreference()).toEqual({ palette: "torii", appearance: "light" });
  });

  it("rejects garbage, foreign JSON, and partial documents as null", () => {
    for (const bad of ["neon", "{}", JSON.stringify({ palette: "neon", appearance: "dark" }), JSON.stringify({ palette: "torii" }), JSON.stringify(null)]) {
      window.localStorage.setItem(THEME_STORAGE_KEY, bad);
      expect(readStoredThemePreference()).toBeNull();
    }
  });

  it("is SSR-safe: no window means no read and no write", () => {
    vi.stubGlobal("window", undefined);
    writeThemePreference({ palette: "shinryoku", appearance: "light" });
    expect(readStoredThemePreference()).toBeNull();
  });

  it("degrades to null when the storage accessor itself throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(readStoredThemePreference()).toBeNull();
  });

  it("degrades to null and skips writes when reading window.localStorage throws", () => {
    const spy = vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("blocked accessor"); });
    expect(readStoredThemePreference()).toBeNull();
    expect(() => { writeThemePreference({ palette: "torii", appearance: "system" }); }).not.toThrow();
    spy.mockRestore();
  });

  it("never throws when the write itself fails", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    expect(() => { writeThemePreference({ palette: "torii", appearance: "system" }); }).not.toThrow();
  });

  it("classifies palettes and appearances precisely", () => {
    expect(isThemePalette("torii")).toBe(true);
    expect(isThemePalette("neon")).toBe(false);
    expect(isThemeAppearance("system")).toBe(true);
    expect(isThemeAppearance("auto")).toBe(false);
  });
});

describe("appearance resolution", () => {
  it("resolves explicit light/dark without consulting the OS", () => {
    expect(resolveAppearance({ palette: "torii", appearance: "light" })).toBe("light");
    expect(resolveAppearance({ palette: "torii", appearance: "dark" })).toBe("dark");
  });

  it("resolves system against the OS scheme when matchMedia is present", () => {
    vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: true }));
    expect(resolveAppearance({ palette: "torii", appearance: "system" })).toBe("dark");
    expect(systemAppearanceIsDark()).toBe(true);
  });

  it("resolves light when matchMedia is absent entirely", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(systemAppearanceIsDark()).toBe(false);
  });
});

describe("listenSystemScheme — live OS resolution", () => {
  it("re-stamps on a scheme change and detaches with its cleanup", () => {
    const listeners: ((event: unknown) => void)[] = [];
    const query = {
      matches: false,
      media: "(prefers-color-scheme: dark)",
      addEventListener: vi.fn((_t: string, l: (event: unknown) => void) => { listeners.push(l); }),
      removeEventListener: vi.fn((_t: string, l: (event: unknown) => void) => { listeners.splice(listeners.indexOf(l), 1); }),
    };
    vi.stubGlobal("matchMedia", vi.fn().mockReturnValue(query));
    const stop = listenSystemScheme({ palette: "torii", appearance: "system" });
    expect(listeners.length).toBe(1);
    listeners[0]?.({});
    expect(document.documentElement.dataset.palette).toBe("torii");
    stop?.();
    expect(query.removeEventListener).toHaveBeenCalled();
  });

  it("never listens during SSR or without matchMedia", () => {
    vi.stubGlobal("window", undefined);
    expect(listenSystemScheme({ palette: "torii", appearance: "system" })).toBeUndefined();
    vi.unstubAllGlobals();
    vi.stubGlobal("matchMedia", undefined);
    expect(listenSystemScheme({ palette: "torii", appearance: "system" })).toBeUndefined();
  });
});

describe("applyThemeAttributes — the exact v4-tokens.css attribute contract", () => {
  it("stamps data-palette always and data-theme day for a light resolution", () => {
    applyThemeAttributes({ palette: "sora", appearance: "light" });
    expect(document.documentElement.dataset.palette).toBe("sora");
    expect(document.documentElement.dataset.appearance).toBeUndefined();
    expect(document.documentElement.dataset.theme).toBe("day");
  });

  it("stamps data-appearance dark plus the legacy night mirror in dark", () => {
    applyThemeAttributes({ palette: "shinryoku", appearance: "dark" });
    expect(document.documentElement.dataset.appearance).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("night");
  });

  it("clears a previously stamped dark appearance when the resolution flips to light", () => {
    applyThemeAttributes({ palette: "torii", appearance: "dark" });
    applyThemeAttributes({ palette: "torii", appearance: "light" });
    expect(document.documentElement.dataset.appearance).toBeUndefined();
  });
});
