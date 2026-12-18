/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it } from "vitest";
import { listMockSavedRoutes, MOCK_SAVED_ROUTES_KEY } from "../../../src/mocks/saved-route-store";
import { resetMockSessionMemory } from "../../../src/lib/dev-mock-session-storage";

beforeEach(() => {
  globalThis.sessionStorage.clear();
  resetMockSessionMemory();
});

describe("mock saved-route store parsing", () => {
  it("seeds routes only when storage is missing or malformed", () => {
    const malformed = [
      "{bad", "null", "[]", JSON.stringify({ routes: "nope", creates: {} }),
      JSON.stringify({ routes: [{}], creates: {} }),
      JSON.stringify({ routes: [], creates: [] }),
      JSON.stringify({ routes: [], creates: null }),
      JSON.stringify({ routes: [], creates: { key: { fingerprint: 1, route: {} } } }),
      JSON.stringify({ routes: [], creates: { key: { fingerprint: "fp", route: {} } } }),
    ];
    for (const raw of malformed) {
      globalThis.sessionStorage.setItem(MOCK_SAVED_ROUTES_KEY, raw);
      expect(listMockSavedRoutes()).toHaveLength(3);
    }
  });

  it("accepts a valid stored store and keeps an intentionally empty route list", () => {
    globalThis.sessionStorage.setItem(MOCK_SAVED_ROUTES_KEY, JSON.stringify({ routes: [], creates: {} }));
    expect(listMockSavedRoutes()).toEqual([]);
  });
});
