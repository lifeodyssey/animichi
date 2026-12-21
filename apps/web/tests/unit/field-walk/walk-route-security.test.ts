/**
 * @vitest-environment jsdom
 *
 * SUT: the saved-walk cache access boundary (Devin review r6 finding 1) —
 * a cached offline snapshot is the walker's PRIVATE itinerary, so it may
 * only ever answer a genuine transport failure. An authoritative server
 * answer — the account does not own the route, or a 401/403 refusal — must
 * never serve the cache and must evict it, or a signed-out visitor (or a
 * different account) on the same browser reads the previous account's walk.
 * Differential: before the classification every failure fell back to cache.
 */

import { describe, expect, it, vi } from "vitest";
import { createWalkRouteLoader, memoryWalkSnapshotStore } from "../../../src/components/field-walk/lib/walk-route-loader";
import type { WalkRouteReadPort } from "../../../src/components/field-walk/lib/load-route-detail";
import { browserWalkSnapshotStore } from "../../../src/components/field-walk/lib/walk-route-loader";
import { readWalkSnapshot, removeWalkSnapshot, writeWalkSnapshot } from "../../../src/lib/walk/walk-snapshot-storage";

const ROUTE = "route-security-1";
const STOPS = JSON.stringify([{ groupId: "walk-p1", anchorPoint: { id: "p1", name: "n", bangumi_id: "b", screenshot_url: "u", latitude: 1, longitude: 2 }, memberPoints: [], swapCandidates: [], duration: { transitMinutes: 0, walkMinutes: 0, dwellMinutes: 0 } }]);

function seededStore() {
  const store = memoryWalkSnapshotStore();
  store.write(ROUTE, STOPS);
  return store;
}

function rejectingPort(error: Error): WalkRouteReadPort {
  return { listOwned: () => Promise.reject(error), planItinerary: () => Promise.reject(error) };
}

function rejectingStringPort(): WalkRouteReadPort {
  /* A non-Error rejection reaches the boundary when the transport layer
   * throws a bare value — the loader must treat it as transport, not auth. */
  return { listOwned: () => Promise.reject(new Error("offline-string")), planItinerary: () => Promise.reject(new Error("offline-string")) };
}

function unownedPort(): WalkRouteReadPort {
  return {
    listOwned: () => Promise.resolve({ saved_routes: [] }),
    planItinerary: () => Promise.reject(new Error("never reached")),
  };
}

describe("walk cache access boundary", () => {
  it("a 401 refusal never serves the cache and evicts it", async () => {
    const store = seededStore();
    const loader = createWalkRouteLoader(rejectingPort(Object.assign(new Error("auth"), { status: 401 })), store);
    expect(await loader(ROUTE)).toBeUndefined();
    expect(store.read(ROUTE)).toBeUndefined();
  });

  it("a 403 refusal never serves the cache and evicts it", async () => {
    const store = seededStore();
    const loader = createWalkRouteLoader(rejectingPort(Object.assign(new Error("forbidden"), { status: 403 })), store);
    expect(await loader(ROUTE)).toBeUndefined();
    expect(store.read(ROUTE)).toBeUndefined();
  });

  it("an UNAUTHORIZED-coded refusal is denied even without a numeric status", async () => {
    const store = seededStore();
    const loader = createWalkRouteLoader(rejectingPort(Object.assign(new Error("auth"), { code: "UNAUTHORIZED" })), store);
    expect(await loader(ROUTE)).toBeUndefined();
    expect(store.read(ROUTE)).toBeUndefined();
  });

  it("a FORBIDDEN-coded refusal is denied even without a numeric status", async () => {
    const store = seededStore();
    const loader = createWalkRouteLoader(rejectingPort(Object.assign(new Error("auth"), { code: "FORBIDDEN" })), store);
    expect(await loader(ROUTE)).toBeUndefined();
    expect(store.read(ROUTE)).toBeUndefined();
  });

  it("an authoritative unowned answer never serves the cache and evicts it", async () => {
    const store = seededStore();
    const loader = createWalkRouteLoader(unownedPort(), store);
    expect(await loader(ROUTE)).toBeUndefined();
    expect(store.read(ROUTE)).toBeUndefined();
  });

  it("a genuine network failure still serves the cached snapshot", async () => {
    const store = seededStore();
    const loader = createWalkRouteLoader(rejectingPort(new TypeError("fetch failed")), store);
    const payload = await loader(ROUTE);
    expect(payload?.clusters[0]?.groupId).toBe("walk-p1");
    expect(store.read(ROUTE)).toBe(STOPS);
  });

  it("a 5xx upstream failure still serves the cached snapshot", async () => {
    const store = seededStore();
    const loader = createWalkRouteLoader(rejectingPort(Object.assign(new Error("upstream"), { status: 502 })), store);
    expect((await loader(ROUTE))?.clusters).toHaveLength(1);
  });

  it("a plain Error without status or code counts as transport and serves the cache", async () => {
    const store = seededStore();
    const loader = createWalkRouteLoader(rejectingStringPort(), store);
    expect((await loader(ROUTE))?.clusters).toHaveLength(1);
  });
});

describe("snapshot eviction adapter", () => {
  it("removeWalkSnapshot deletes the route's entry from browser storage", () => {
    writeWalkSnapshot(ROUTE, "[]");
    removeWalkSnapshot(ROUTE);
    expect(readWalkSnapshot(ROUTE)).toBeUndefined();
  });

  it("a throwing removeItem never escapes the adapter", () => {
    const spy = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new DOMException("denied", "SecurityError"); });
    try {
      expect(() => { removeWalkSnapshot(ROUTE); }).not.toThrow();
    } finally {
      spy.mockRestore();
    }
  });

  it("browserWalkSnapshotStore remove delegates to the adapter", () => {
    browserWalkSnapshotStore().write(ROUTE, "[]");
    browserWalkSnapshotStore().remove(ROUTE);
    expect(readWalkSnapshot(ROUTE)).toBeUndefined();
  });
});
