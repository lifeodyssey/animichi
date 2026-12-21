/**
 * @vitest-environment jsdom
 *
 * SUT: the `/walk/<saved-route-id>` hydration contract — the walk loads the
 * owned saved route through the injected `loadRoute` seam, an unrelated
 * guest draft NEVER renders under another route's URL, and the route-keyed
 * offline snapshot survives the mountain reload. Plus the loader's own
 * projection and persistence behavior through fake read ports.
 */

import { describe, expect, it } from "vitest";
import { createWalkController } from "../../../src/components/field-walk/lib/walk-controller";
import type { WalkRoutePayload } from "../../../src/components/field-walk/lib/walk-route-loader";
import { clustersOfItinerary, createWalkRouteLoader, memoryWalkSnapshotStore } from "../../../src/components/field-walk/lib/walk-route-loader";
import type { Itinerary, Point, SavedRoute } from "@animichi/contract";
import type { GuestStorePort } from "../../../src/platform/ports";
import { flushAsync, makeWalkDeps, UJI_BRIDGE, UJI_SHRINE, walkClustersJson, WALK_DRAFT_ID } from "./walk-fixtures";


/* Clone through the prototype chain so the rejection override is the ONLY
 * behavior that changes — instance spreads lose prototype methods. */
function cloneStore(store: GuestStorePort): GuestStorePort {
  const rejection = () => Promise.reject(new Error("IndexedDB is unavailable"));
  return Object.assign(Object.create(Object.getPrototypeOf(store) as object) as GuestStorePort, store, { readDraft: rejection, readCheckInOutbox: rejection });
}

function payloadOf(clustersJson: string = walkClustersJson()): WalkRoutePayload {
  return { title: "宇治巡礼", clusters: JSON.parse(clustersJson) as never };
}

describe("walk hydration by route identity", () => {
  it("(a) /walk/<saved-id> hydrates stops from the loader with an EMPTY guest store", async () => {
    const rig = makeWalkDeps({ draft: false });
    const deps = { ...rig.deps, loadRoute: () => Promise.resolve(payloadOf()) };
    const controller = createWalkController({ routeId: "saved-route-uuid", deps });
    await flushAsync();
    expect(controller.snapshot().clusters).toHaveLength(3);
    expect(controller.snapshot().selection?.pointId).toBe("point-keihan-uji");
    controller.dispose();
  });

  it("(b) an unrelated guest draft NEVER renders under /walk/<other-id>", async () => {
    const rig = makeWalkDeps();
    const controller = createWalkController({ routeId: "some-other-route", deps: rig.deps });
    await flushAsync();
    expect(controller.snapshot().clusters).toEqual([]);
    expect(controller.snapshot().draftId).toBeUndefined();
    expect(controller.snapshot().hydrating).toBe(false);
    controller.dispose();
  });

});

describe("walk hydration degraded-store precedence", () => {
  it("(blocker 2) /walk/<saved-id> hydrates the network route even when IndexedDB rejects", async () => {
    const rig = makeWalkDeps({ draft: false });
    const rejecting = cloneStore(rig.guestStore);
    const deps = { ...rig.deps, guestStore: rejecting, loadRoute: () => Promise.resolve(payloadOf()) };
    const controller = createWalkController({ routeId: "saved-route-uuid", deps });
    await flushAsync();
    expect(controller.snapshot().clusters).toHaveLength(3);
    expect(controller.snapshot().hydrationFailed).toBe(false);
    controller.dispose();
  });

  it("(blocker 2) failed reports only when the store AND the route load both fail", async () => {
    const rig = makeWalkDeps({ draft: false });
    const rejecting = cloneStore(rig.guestStore);
    const deps = { ...rig.deps, guestStore: rejecting, loadRoute: () => Promise.reject(new Error("offline")) };
    const controller = createWalkController({ routeId: "saved-route-uuid", deps });
    await flushAsync();
    expect(controller.snapshot().clusters).toEqual([]);
    expect(controller.snapshot().hydrationFailed).toBe(true);
    controller.dispose();
  });

  it("the guest draft renders when the URL id matches its identity", async () => {
    const rig = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_DRAFT_ID, deps: rig.deps });
    await flushAsync();
    expect(controller.snapshot().clusters).toHaveLength(3);
    controller.dispose();
  });

  it("the guest draft renders under the explicit /walk/draft address", async () => {
    const rig = makeWalkDeps();
    const controller = createWalkController({ routeId: "draft", deps: rig.deps });
    await flushAsync();
    expect(controller.snapshot().clusters).toHaveLength(3);
    controller.dispose();
  });

  it("(c) once loaded online, the offline reload restores the same stops", async () => {
    const snapshots = memoryWalkSnapshotStore();
    const port = portOf({ offline: false });
    const online = createWalkRouteLoader(port, snapshots);
    const first = await online("route-uuid-1");
    expect(first?.clusters).toHaveLength(2);
    const failing = createWalkRouteLoader(portOf({ offline: true }), snapshots);
    const reloaded = await failing("route-uuid-1");
    expect(reloaded?.clusters.map((cluster) => cluster.anchorPoint.id)).toEqual(first?.clusters.map((cluster) => cluster.anchorPoint.id));
  });

  it("a route the loader has nothing for falls back honestly to undefined", async () => {
    const failing = createWalkRouteLoader(portOf({ offline: true }), memoryWalkSnapshotStore());
    expect(await failing("never-loaded")).toBeUndefined();
  });
});

interface FakePortOptions {
  readonly offline: boolean;
}

const SAVED_UUID = "6f1a2b3c-4d5e-4f60-9a7b-8c9d0e1f2a3b";

function timedStop(point: Point): { cluster_id: string; name: string; arrive: string; depart: string; dwell_minutes: number; lat: number; lng: number; photo_count: number } {
  return { cluster_id: `walk-${point.id}`, name: point.name, arrive: "09:00", depart: "09:30", dwell_minutes: 30, lat: point.latitude, lng: point.longitude, photo_count: 0 };
}

function itineraryOf(points: readonly Point[]): Itinerary {
  return {
    ordered_points: [...points],
    point_count: points.length,
    timed_itinerary: { stops: points.map(timedStop), legs: [], total_minutes: 60, total_distance_m: 1200 },
  };
}

function portOf(options: FakePortOptions) {
  const route: SavedRoute = { id: "route-uuid-1", title: "宇治巡礼", point_ids: [UJI_BRIDGE.id, UJI_SHRINE.id], status: "saved", saved_at: null, updated_at: "2026-12-21T00:00:00.000Z" };
  return {
    listOwned: () => options.offline ? Promise.reject(new Error("offline")) : Promise.resolve({ saved_routes: [route] }),
    planItinerary: (pointIds: readonly string[]) => options.offline ? Promise.reject(new Error("offline")) : Promise.resolve(itineraryOf([UJI_BRIDGE, UJI_SHRINE].filter((point) => pointIds.includes(point.id)))),
  };
}

describe("walk-route loader projection", () => {
  it("projects ordered points into one walk cluster per stop in order", () => {
    const clusters = clustersOfItinerary(itineraryOf([UJI_BRIDGE, UJI_SHRINE]));
    expect(clusters).toHaveLength(2);
    expect(clusters[0]?.anchorPoint.id).toBe(UJI_BRIDGE.id);
    expect(clusters[1]?.anchorPoint.id).toBe(UJI_SHRINE.id);
    expect(Array.isArray(clusters[0]?.memberPoints)).toBe(true);
  });

  it("drops malformed snapshot clusters through the boundary parser", async () => {
    const snapshots = memoryWalkSnapshotStore();
    snapshots.write("route-x", JSON.stringify([{ groupId: "g", anchorPoint: { id: "p" } }]));
    const failing = createWalkRouteLoader(portOf({ offline: true }), snapshots);
    const reloaded = await failing("route-x");
    expect(reloaded?.clusters).toEqual([]);
  });

  it("uses the list failure AND the plan failure as snapshot fallbacks", async () => {
    const snapshots = memoryWalkSnapshotStore();
    const listFinePlanFails = {
      listOwned: () => Promise.resolve({ saved_routes: [{ id: SAVED_UUID, title: "t", point_ids: [], status: "saved" as const, saved_at: null, updated_at: "2026-12-21T00:00:00.000Z" }] }),
      planItinerary: () => Promise.reject(new Error("plan failed")),
    };
    const loader = createWalkRouteLoader(listFinePlanFails, snapshots);
    expect(await loader(SAVED_UUID)).toBeUndefined();
  });
});
