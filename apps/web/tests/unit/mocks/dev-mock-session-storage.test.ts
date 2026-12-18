/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readMockSessionValue,
  resetMockSessionMemory,
  writeMockSessionValue,
} from "../../../src/lib/dev-mock-session-storage";

const KEY = "test.mock-session";

beforeEach(() => {
  globalThis.sessionStorage.clear();
  resetMockSessionMemory();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("dev mock session storage", () => {
  it("round-trips values through sessionStorage", () => {
    writeMockSessionValue(KEY, "first");
    expect(readMockSessionValue(KEY)).toBe("first");
    expect(globalThis.sessionStorage.getItem(KEY)).toBe("first");
    expect(readMockSessionValue("missing")).toBeNull();
  });

  it("prefers pending memory over a stale persisted snapshot after a quota refusal", () => {
    writeMockSessionValue(KEY, "persisted");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("quota", "QuotaExceededError"); });
    writeMockSessionValue(KEY, "pending");
    expect(readMockSessionValue(KEY)).toBe("pending");
    expect(globalThis.sessionStorage.getItem(KEY)).toBe("persisted");

    vi.restoreAllMocks();
    writeMockSessionValue(KEY, "fresh");
    expect(readMockSessionValue(KEY)).toBe("fresh");
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    expect(readMockSessionValue(KEY)).toBeNull();
  });

  it("falls back to memory when sessionStorage is absent or refuses writes", () => {
    vi.stubGlobal("sessionStorage", undefined);
    expect(readMockSessionValue("missing-memory")).toBeNull();
    writeMockSessionValue(KEY, "memory-only");
    expect(readMockSessionValue(KEY)).toBe("memory-only");

    vi.unstubAllGlobals();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    resetMockSessionMemory();
    writeMockSessionValue(KEY, "after-refusal");
    expect(readMockSessionValue(KEY)).toBe("after-refusal");
  });

  it("uses memory when sessionStorage access or reads throw", () => {
    const access = vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => { throw new Error("denied"); });
    writeMockSessionValue(KEY, "guarded");
    expect(readMockSessionValue(KEY)).toBe("guarded");
    access.mockRestore();

    vi.stubGlobal("sessionStorage", undefined);
    resetMockSessionMemory();
    writeMockSessionValue("unreachable", "seed");
    vi.unstubAllGlobals();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    expect(readMockSessionValue("unreachable")).toBe("seed");
  });
});
