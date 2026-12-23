/**
 * @vitest-environment jsdom
 *
 * SUT: `src/lib/welcome-storage.ts` — returning-visitor persistence and
 * `?welcome=1` pinning, including storage failure fallbacks.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  WELCOME_SEEN_STORAGE_KEY,
  hasSeenWelcome,
  isWelcomePinned,
  markWelcomeSeen,
} from "../../../src/lib/welcome-storage";

afterEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

describe("welcome-storage", () => {
  it("starts unseen and records seen after markWelcomeSeen", () => {
    expect(hasSeenWelcome()).toBe(false);
    markWelcomeSeen();
    expect(window.localStorage.getItem(WELCOME_SEEN_STORAGE_KEY)).toBe("1");
    expect(hasSeenWelcome()).toBe(true);
  });

  it("degrades safely when localStorage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(hasSeenWelcome()).toBe(false);
    expect(() => { markWelcomeSeen(); }).not.toThrow();
  });

  it("pins welcome via explicit param or URL query", () => {
    expect(isWelcomePinned("1")).toBe(true);
    expect(isWelcomePinned(undefined)).toBe(false);
    window.history.replaceState(null, "", "/?welcome=1");
    expect(isWelcomePinned(undefined)).toBe(true);
  });
});
