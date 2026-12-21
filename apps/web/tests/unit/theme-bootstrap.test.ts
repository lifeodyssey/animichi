/**
 * @vitest-environment jsdom
 *
 * Zero-FOWT contract (FE-T3C): the inline `THEME_BOOTSTRAP_SCRIPT` must stamp
 * the exact attribute shape `v4-tokens.css` consumes — `data-palette` for all
 * three palettes, `data-appearance` only in dark, `data-theme` as the legacy
 * night/day mirror — synchronously, before first paint, for every storage
 * state: the v2 document, the legacy day/night strings, garbage, and nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { THEME_BOOTSTRAP_SCRIPT } from "../../src/components/theme-bootstrap";
import { THEME_STORAGE_KEY } from "../../src/features/config/lib/theme-storage";
import { Route } from "../../src/routes/__root";

/** Execute exactly what the served <head> executes: an inline script tag. */
function runBootstrap(): void {
  const script = document.createElement("script");
  script.textContent = THEME_BOOTSTRAP_SCRIPT;
  document.head.append(script);
  script.remove();
}

/** The same bytes evaluated in the test realm. Vitest's jsdom runs inline
 * script tags against the real jsdom window, which cannot be expanded with
 * a `matchMedia` stub from the test realm (documented in the jsdom-reality
 * case below); the OS-scheme cases therefore eval in-realm — the script
 * itself is byte-identical either way. */
function runBootstrapInRealm(): void {
  window.eval(THEME_BOOTSTRAP_SCRIPT);
}

function store(value: object | string): void {
  window.localStorage.setItem(THEME_STORAGE_KEY, typeof value === "string" ? value : JSON.stringify(value));
}

function stubOsDark(matches: boolean): void {
  vi.stubGlobal("matchMedia", vi.fn().mockImplementation((query: string) => ({
    matches: query.includes("dark") && matches,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })));
}

beforeEach(() => { stubOsDark(false); });

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  delete document.documentElement.dataset.palette;
  delete document.documentElement.dataset.appearance;
  delete document.documentElement.dataset.theme;
});

describe("theme bootstrap script — palette stamping", () => {
  it.each(["torii", "sora", "shinryoku"] as const)("stamps data-palette=%s from the stored document", (palette) => {
    store({ palette, appearance: "light" });
    runBootstrap();
    expect(document.documentElement.dataset.palette).toBe(palette);
  });

  it("falls back to the torii default when nothing is stored", () => {
    runBootstrap();
    expect(document.documentElement.dataset.palette).toBe("torii");
    expect(document.documentElement.dataset.appearance).toBeUndefined();
    expect(document.documentElement.dataset.theme).toBe("day");
  });

  it("ignores a foreign palette or garbage JSON without throwing", () => {
    store({ palette: "neon", appearance: "dark" });
    runBootstrap();
    expect(document.documentElement.dataset.palette).toBe("torii");
    window.localStorage.clear();
    store("not-json-at-all");
    expect(() => { runBootstrap(); }).not.toThrow();
    expect(document.documentElement.dataset.palette).toBe("torii");
  });
});

describe("theme bootstrap script — appearance stamping", () => {
  it("stamps data-appearance=dark plus the night mirror for a dark document", () => {
    store({ palette: "shinryoku", appearance: "dark" });
    runBootstrap();
    expect(document.documentElement.dataset.appearance).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("night");
  });

  it("resolves system to light when the OS scheme query is unavailable (jsdom reality)", () => {
    /* Vitest's jsdom runs inline scripts against the REAL jsdom window, which
     * has no `matchMedia` and cannot be expanded from the test realm — the
     * script's graceful-degradation branch is what executes here. The dark-OS
     * resolution itself is covered through the adapter in
     * `tests/unit/config/theme-storage.test.ts` (`resolveAppearance`), which
     * shares the exact same expression. */
    store({ palette: "torii", appearance: "system" });
    expect(() => { runBootstrap(); }).not.toThrow();
    expect(document.documentElement.dataset.appearance).toBeUndefined();
    expect(document.documentElement.dataset.theme).toBe("day");
  });

  it("migrates the legacy night/day strings into the dark/light resolution", () => {
    store("night");
    runBootstrap();
    expect(document.documentElement.dataset.appearance).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("night");
    window.localStorage.clear();
    store("day");
    document.documentElement.removeAttribute("data-appearance");
    runBootstrap();
    expect(document.documentElement.dataset.appearance).toBeUndefined();
    expect(document.documentElement.dataset.theme).toBe("day");
  });

  it("keeps a stored light appearance light even on a dark OS", () => {
    store({ palette: "sora", appearance: "light" });
    stubOsDark(true);
    runBootstrap();
    expect(document.documentElement.dataset.appearance).toBeUndefined();
    expect(document.documentElement.dataset.theme).toBe("day");
  });
});

describe("theme bootstrap script — corrupt-document parity and blocked storage", () => {
  it("a half-corrupt document falls back as a whole, exactly like the adapter", () => {
    /* `{"palette":"bogus","appearance":"dark"}` must NOT boot torii+dark:
     * the adapter's `validDocument` discards the whole document when either
     * field is invalid, so hydration would otherwise flip the booted theme. */
    store({ palette: "bogus", appearance: "dark" });
    runBootstrap();
    expect(document.documentElement.dataset.palette).toBe("torii");
    expect(document.documentElement.dataset.appearance).toBeUndefined();
    expect(document.documentElement.dataset.theme).toBe("day");
  });

  it("a valid document resolves dark on a dark OS before first paint", () => {
    store({ palette: "shinryoku", appearance: "system" });
    stubOsDark(true);
    runBootstrapInRealm();
    expect(document.documentElement.dataset.palette).toBe("shinryoku");
    expect(document.documentElement.dataset.appearance).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("night");
  });

  it("blocked storage still stamps the default palette and the dark-OS appearance", () => {
    stubOsDark(true);
    const original = Object.getOwnPropertyDescriptor(Storage.prototype, "getItem");
    if (original === undefined) throw new Error("Storage.prototype.getItem missing");
    Object.defineProperty(Storage.prototype, "getItem", { value: () => { throw new DOMException("denied", "SecurityError"); }, configurable: true });
    try {
      expect(() => { runBootstrapInRealm(); }).not.toThrow();
    } finally {
      Object.defineProperty(Storage.prototype, "getItem", original);
    }
    expect(document.documentElement.dataset.palette).toBe("torii");
    expect(document.documentElement.dataset.appearance).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("night");
  });
});

describe("root route head", () => {
  it("ships the theme bootstrap as an inline script for every route", () => {
    const head = Route.options.head?.({} as never);
    const scripts = (head as { scripts?: readonly { children?: string }[] }).scripts ?? [];
    const inline = scripts.map((script) => script.children ?? "").join("\n");
    expect(inline).toContain(THEME_STORAGE_KEY);
  });

  it("tints the browser chrome with the Kyoto washi grounds", async () => {
    const source = await import("../../src/routes/__root.tsx?raw");
    expect(source.default).toContain("#fcfbf8");
    expect(source.default).toContain("#191716");
  });
});
