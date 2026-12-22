/** @vitest-environment jsdom */
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TURNSTILE_TEST_SITE_KEY,
  configuredTurnstileSiteKey,
  currentTurnstileSiteKey,
  resetTurnstileWidget,
  resolveTurnstileSiteKey,
} from "../../../src/lib/turnstile/challenge-contract";
import { clearTurnstileToken } from "../../../src/lib/turnstile/token-store";
import { RUNTIME_CONFIG_GLOBAL_KEY } from "../../../src/lib/runtime-config/provider";
import { DEFAULT_RUNTIME_CONFIG } from "../../../src/lib/runtime-config/runtime-config";

const SITE_KEY = "0x4AAAAAAAsitekey24chars";

afterEach(() => {
  cleanup();
  clearTurnstileToken();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("site key shape assertion", () => {
  it("accepts a 24-character site key", () => {
    expect(resolveTurnstileSiteKey(SITE_KEY)).toBe(SITE_KEY);
  });

  it("rejects a 35-character value — that length is the SECRET", () => {
    const secretShaped = "x".repeat(35);
    expect(() => resolveTurnstileSiteKey(secretShaped)).toThrow(/SECRET/);
  });

  it("rejects a missing site key", () => {
    expect(() => resolveTurnstileSiteKey(undefined)).toThrow(/24 characters/);
  });

  it("never echoes the offending value in the error message", () => {
    const secretShaped = "WRONG-LENGTH-VALUE-NOT-A-SITE-KEY";
    const read = () => resolveTurnstileSiteKey(secretShaped);
    expect(read).toThrow(/must be 24 characters/);
    expect(read).not.toThrow(new RegExp(secretShaped));
  });

  it("currentTurnstileSiteKey reads the injected runtime config site key", () => {
    vi.stubGlobal(RUNTIME_CONFIG_GLOBAL_KEY, { ...DEFAULT_RUNTIME_CONFIG, turnstileSiteKey: SITE_KEY });
    expect(currentTurnstileSiteKey()).toBe(SITE_KEY);
  });

  it("currentTurnstileSiteKey fails loudly on a malformed config value", () => {
    /* A wrong-shape key is rejected at LOAD time by the runtime-config schema
     * (24-char alphanumeric pattern, fail-closed) — the loader surfaces that
     * error instead of a use-time check. */
    vi.stubGlobal(RUNTIME_CONFIG_GLOBAL_KEY, { ...DEFAULT_RUNTIME_CONFIG, turnstileSiteKey: "x".repeat(25) });
    expect(() => currentTurnstileSiteKey()).toThrow(/runtime config invalid/);
  });
});

describe("optional site key (issue #447 mount decision)", () => {
  it("reports no site key for an unconfigured production build", () => {
    expect(configuredTurnstileSiteKey("", false)).toBeUndefined();
    expect(configuredTurnstileSiteKey(undefined, false)).toBeUndefined();
  });

  it("falls back to Cloudflare's always-passing test key in dev", () => {
    expect(configuredTurnstileSiteKey(undefined, true)).toBe(TURNSTILE_TEST_SITE_KEY);
    expect(TURNSTILE_TEST_SITE_KEY).toHaveLength(24);
  });

  it("prefers a configured 24-character key over the dev fallback", () => {
    expect(configuredTurnstileSiteKey(SITE_KEY, true)).toBe(SITE_KEY);
  });

  it("still throws on a secret-shaped value — a wrong key must never render", () => {
    expect(() => configuredTurnstileSiteKey("x".repeat(35), true)).toThrow(/SECRET/);
  });
});

describe("re-arming after a rejection", () => {
  it("resets the widget so the retry does not replay a spent token", () => {
    const reset = vi.fn();
    window.turnstile = { reset };
    resetTurnstileWidget();
    expect(reset).toHaveBeenCalledTimes(1);
    window.turnstile = undefined;
  });

  it("is a no-op before the loader has defined the global", () => {
    window.turnstile = undefined;
    expect(() => { resetTurnstileWidget(); }).not.toThrow();
  });
});
