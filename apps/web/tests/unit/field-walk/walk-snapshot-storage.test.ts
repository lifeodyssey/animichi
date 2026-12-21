/**
 * @vitest-environment jsdom
 *
 * SUT: the walk snapshot storage adapter — browser roundtrips and every
 * throw layer: a throwing `localStorage` accessor (privacy mode), throwing
 * `getItem` (SecurityError) and `setItem` (QuotaExceededError). Every layer
 * degrades silently — a storage failure NEVER escapes into the walk, so an
 * online route load can never turn into an empty walk.
 */

import { describe, expect, it } from "vitest";
import { browserWalkSnapshotStore, createWalkRouteLoader } from "../../../src/components/field-walk/lib/walk-route-loader";
import { readWalkSnapshot, writeWalkSnapshot } from "../../../src/lib/walk/walk-snapshot-storage";
import type { Point, SavedRoute, Itinerary } from "@animichi/contract";
import { UJI_BRIDGE, UJI_SHRINE } from "./walk-fixtures";

function swapLocalStorage(value: unknown): () => void {
  const original = Object.getOwnPropertyDescriptor(window, "localStorage");
  Object.defineProperty(window, "localStorage", { configurable: true, value });
  return () => {
    if (original !== undefined) Object.defineProperty(window, "localStorage", original);
  };
}

function quotaStorage() {
  return { getItem: () => null, setItem() { throw new DOMException("quota", "QuotaExceededError"); }, removeItem() { return undefined; }, clear() { return undefined; }, key: () => null, length: 0 };
}

function throwingStorage() {
  return { getItem() { throw new Error("SecurityError"); }, setItem() { throw new Error("SecurityError"); }, removeItem() { return undefined; }, clear() { return undefined; }, key: () => null, length: 0 };
}

function timedStop(point: Point) {
  return { cluster_id: `walk-${point.id}`, name: point.name, arrive: "09:00", depart: "09:30", dwell_minutes: 30, lat: point.latitude, lng: point.longitude, photo_count: 0 };
}

function itineraryOf(points: readonly Point[]): Itinerary {
  return { ordered_points: [...points], point_count: points.length, timed_itinerary: { stops: points.map(timedStop), legs: [], total_minutes: 60, total_distance_m: 1200 } };
}

function livePort() {
  const route: SavedRoute = { id: "route-uuid-1", title: "宇治巡礼", point_ids: [UJI_BRIDGE.id, UJI_SHRINE.id], status: "saved", saved_at: null, updated_at: "2026-12-21T00:00:00.000Z" };
  return {
    listOwned: () => Promise.resolve({ saved_routes: [route] }),
    planItinerary: (pointIds: readonly string[]) => Promise.resolve(itineraryOf([UJI_BRIDGE, UJI_SHRINE].filter((point) => pointIds.includes(point.id)))),
  };
}

describe("walk snapshot storage adapter", () => {
  it("roundtrips one route's snapshot through the browser store in jsdom", () => {
    writeWalkSnapshot("route-rt", "[{\"groupId\":\"g\"}]");
    expect(readWalkSnapshot("route-rt")).toBe("[{\"groupId\":\"g\"}]");
    expect(readWalkSnapshot("never-written")).toBeUndefined();
    expect(browserWalkSnapshotStore().read("route-rt")).toBe("[{\"groupId\":\"g\"}]");
    browserWalkSnapshotStore().write("route-rt-2", "[]");
    expect(readWalkSnapshot("route-rt-2")).toBe("[]");
  });

  it("answers inert when the host's localStorage accessor throws (privacy mode)", () => {
    const original = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new Error("denied"); } });
    try {
      expect(readWalkSnapshot("route-rt")).toBeUndefined();
      writeWalkSnapshot("route-x", "[]");
      expect(readWalkSnapshot("route-x")).toBeUndefined();
    } finally {
      if (original !== undefined) Object.defineProperty(window, "localStorage", original);
    }
  });

  it("read answers undefined when getItem itself throws", () => {
    const restore = swapLocalStorage(throwingStorage());
    try {
      expect(readWalkSnapshot("route-rt")).toBeUndefined();
    } finally {
      restore();
    }
  });

  it("an online loadRoute still resolves when setItem throws QuotaExceededError", async () => {
    const restore = swapLocalStorage(quotaStorage());
    try {
      const loader = createWalkRouteLoader(livePort(), browserWalkSnapshotStore());
      const loaded = await loader("route-uuid-1");
      expect(loaded?.clusters).toHaveLength(2);
    } finally {
      restore();
    }
  });
});
