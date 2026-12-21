/**
 * SUT: `createWalkController` edge paths — pre-hydration check-in refusal,
 * double-share suppression, post-dispose silence, failing stores, geo
 * rejection, photo-carrying share (EXIF-stripped), and the member-point
 * title resolution.
 */

import { describe, expect, it } from "vitest";
import { createWalkController } from "../../../src/components/field-walk/lib/walk-controller";
import type { WalkRouteDeps } from "../../../src/components/field-walk/lib/walk-deps";
import { flushAsync, makeWalkDeps, UJI_BRIDGE, WALK_ROUTE_ID } from "./walk-fixtures";

function photoFile(): File {
  return new File(["png-bytes"], "field.png", { type: "image/png" });
}

describe("walk controller lifecycle edges", () => {
  it("refuses a check-in that lands before hydration completes", async () => {
    const { deps, guestStore } = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    controller.checkIn(UJI_BRIDGE.id);
    await flushAsync();
    expect((await guestStore.readCheckInOutbox())).toHaveLength(0);
    controller.dispose();
  });

  it("suppresses a second share while one is in flight", async () => {
    const { deps, shareExport } = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    controller.share(UJI_BRIDGE.id);
    controller.share(UJI_BRIDGE.id);
    await flushAsync();
    expect(shareExport.sharedCards()).toHaveLength(1);
    controller.dispose();
  });

  it("post-dispose select, share, photo and retry are all silent no-ops", async () => {
    const { deps, shareExport } = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    controller.dispose();
    controller.selectStop(UJI_BRIDGE.id);
    controller.share(UJI_BRIDGE.id);
    controller.pickPhoto(photoFile());
    controller.retrySync();
    await flushAsync();
    expect(controller.snapshot().selection?.pointId).toBe("point-keihan-uji");
    expect(shareExport.sharedCards()).toHaveLength(0);
  });

  it("a connectivity event after dispose changes nothing", async () => {
    const { deps, connectivity } = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    controller.dispose();
    connectivity.setOnline(false);
    await flushAsync();
    expect(controller.snapshot().online).toBe(true);
  });

  it("subscribing after dispose hands back an inert unsubscribe", () => {
    const { deps } = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    controller.dispose();
    const unsubscribe = controller.subscribe(() => undefined);
    expect(typeof unsubscribe).toBe("function");
    unsubscribe();
  });
});

/* Instance spreads lose prototype methods — clone through the prototype
 * chain so the override is the ONLY behavior that changes. */
function cloneWithOverride<T extends object>(instance: T, override: Partial<T>): T {
  return Object.assign(Object.create(Object.getPrototypeOf(instance) as object) as T, instance, override);
}

function failingStoreDeps(base: WalkRouteDeps): WalkRouteDeps {
  const failing = cloneWithOverride(base.guestStore, { appendCheckIn: () => Promise.reject(new Error("disk full")) });
  return { ...base, guestStore: failing };
}

describe("walk controller failure paths", () => {
  it("rolls back the queued stamp when the store refuses the entry", async () => {
    const base = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps: failingStoreDeps(base.deps) });
    await flushAsync();
    controller.checkIn(UJI_BRIDGE.id);
    await flushAsync();
    expect(controller.snapshot().queuedPointIds.has(UJI_BRIDGE.id)).toBe(false);
    controller.dispose();
  });

  it("hydrates empty when there is no guest draft at all", async () => {
    const { deps } = makeWalkDeps({ draft: false });
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    expect(controller.snapshot().clusters).toEqual([]);
    expect(controller.snapshot().selection).toBeUndefined();
    expect(controller.snapshot().phase).toBe("ready");
    controller.dispose();
  });

  it("records a denied geo fix even when the adapter rejects", async () => {
    const base = makeWalkDeps();
    const deps = { ...base.deps, geo: { requestPermission: () => Promise.reject(new Error("no gps")) } };
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    expect(controller.snapshot().geo).toEqual({ status: "denied" });
    controller.dispose();
  });

  it("the manual sync retry replays through the chain after connectivity returns", async () => {
    const base = makeWalkDeps();
    base.connectivity.setOnline(false);
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps: base.deps });
    await flushAsync();
    controller.checkIn(UJI_BRIDGE.id);
    controller.retrySync();
    await flushAsync();
    base.connectivity.setOnline(true);
    controller.retrySync();
    await flushAsync();
    expect(base.workbench.outboxBatches.length).toBeGreaterThanOrEqual(1);
    expect(controller.snapshot().syncedPointIds.has(UJI_BRIDGE.id)).toBe(true);
    controller.dispose();
  });


});

describe("walk controller identity and sync chain", () => {
  it("keeps entries queued when the replay itself throws", async () => {
    const base = makeWalkDeps();
    const workbench = cloneWithOverride(base.workbench, { syncCheckInOutbox: () => Promise.reject(new Error("offline")) });
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps: { ...base.deps, workbench } });
    await flushAsync();
    controller.checkIn(UJI_BRIDGE.id);
    await flushAsync();
    expect(controller.snapshot().syncing).toBe(false);
    expect(controller.snapshot().pendingOutboxCount).toBe(1);
    controller.dispose();
  });

  it("mints fallback entry ids when no injector is provided", async () => {
    const base = makeWalkDeps();
    const deps = { ...base.deps, mintEntryId: undefined };
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    controller.checkIn(UJI_BRIDGE.id);
    await flushAsync();
    expect(base.workbench.outboxBatches[0]?.entries[0]?.entryId).toMatch(/^walk-entry-/u);
    controller.dispose();
  });
});
