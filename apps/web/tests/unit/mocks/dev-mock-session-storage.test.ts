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

  it("falls back to memory when sessionStorage is absent or refuses writes", () => {
    vi.stubGlobal("sessionStorage", undefined);
    writeMockSessionValue(KEY, "memory-only");
    expect(readMockSessionValue(KEY)).toBe("memory-only");

    vi.unstubAllGlobals();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    resetMockSessionMemory();
    writeMockSessionValue(KEY, "after-refusal");
    expect(readMockSessionValue(KEY)).toBe("after-refusal");
  });

  it("uses memory when sessionStorage reads throw", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    resetMockSessionMemory();
    writeMockSessionValue("unreachable", "seed");
    expect(readMockSessionValue("unreachable")).toBeNull();
  });
});
