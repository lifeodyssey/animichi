/**
 * SUT: `createWalkController` disposal and hydration-failure guards — every
 * continuation a dispose can interrupt must go silent: connectivity events,
 * hydration, geo fixes, sync chains and shares; and the degraded-storage
 * error state recovers through its retry.
 */

import { describe, expect, it } from "vitest";
import { createWalkController } from "../../../src/components/field-walk/lib/walk-controller";
import { flushAsync, makeWalkDeps, UJI_BRIDGE, WALK_ROUTE_ID } from "./walk-fixtures";

function cloneWithOverride<T extends object>(instance: T, override: Partial<T>): T {
  return Object.assign(Object.create(Object.getPrototypeOf(instance) as object) as T, instance, override);
}

describe("walk controller double dispose and connectivity edges", () => {
  it("a second dispose is a silent no-op", async () => {
    const { deps } = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    controller.dispose();
    controller.dispose();
    expect(controller.snapshot().phase).toBe("ready");
  });

  it("dropping offline mid-walk never enqueues a sync", async () => {
    const { deps, connectivity, workbench } = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    connectivity.setOnline(false);
    await flushAsync();
    expect(workbench.outboxBatches).toHaveLength(0);
    expect(controller.snapshot().online).toBe(false);
    controller.dispose();
  });
});

describe("walk controller hydration failure honesty", () => {
  it("surfaces hydrationFailed when the store cannot be read at all", async () => {
    const base = makeWalkDeps();
    const store = cloneWithOverride(base.guestStore, { readDraft: () => Promise.reject(new Error("blocked")) });
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps: { ...base.deps, guestStore: store } });
    await flushAsync();
    expect(controller.snapshot().hydrationFailed).toBe(true);
    expect(controller.snapshot().clusters).toEqual([]);
    controller.dispose();
  });

  it("rehydrates cleanly once the store recovers", async () => {
    const base = makeWalkDeps();
    let blocked = true;
    const store = cloneWithOverride(base.guestStore, {
      readDraft: () => blocked ? Promise.reject(new Error("blocked")) : base.guestStore.readDraft(),
    });
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps: { ...base.deps, guestStore: store } });
    await flushAsync();
    expect(controller.snapshot().hydrationFailed).toBe(true);
    blocked = false;
    controller.retrySync();
    await flushAsync();
    expect(controller.snapshot().hydrationFailed).toBe(false);
    expect(controller.snapshot().clusters).toHaveLength(3);
    controller.dispose();
  });
});

describe("walk controller dispose mid-flight guards", () => {
  it("disposing before hydration completes never publishes the draft", async () => {
    const base = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps: base.deps });
    controller.dispose();
    await flushAsync();
    expect(controller.snapshot().phase).toBe("hydrating");
    expect(controller.snapshot().clusters).toEqual([]);
  });

  it("disposing before the geo fix lands never publishes it", async () => {
    const base = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps: base.deps });
    controller.dispose();
    await flushAsync();
    expect(controller.snapshot().geo).toBeUndefined();
  });

  it("disposing immediately after a check-in silences its continuation commits", async () => {
    const base = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps: base.deps });
    await flushAsync();
    base.connectivity.setOnline(false);
    controller.checkIn(UJI_BRIDGE.id);
    controller.dispose();
    await flushAsync();
    expect(controller.snapshot().pendingOutboxCount).toBe(0);
  });

  it("disposing mid-sync never republishes outbox state", async () => {
    const base = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps: base.deps });
    await flushAsync();
    controller.checkIn(UJI_BRIDGE.id);
    controller.dispose();
    await flushAsync();
    expect(controller.snapshot().pendingOutboxCount).toBe(0);
    expect(controller.snapshot().syncing).toBe(false);
  });

  it("disposing mid-share drops the busy flag silently", async () => {
    const base = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps: base.deps });
    await flushAsync();
    controller.share(UJI_BRIDGE.id);
    controller.dispose();
    await flushAsync();
    expect(controller.snapshot().sharing).toBe(true);
  });
});

describe("walk controller deeper branch paths", () => {
  it("a retrySync while already online replays immediately", async () => {
    const { deps, workbench, connectivity } = makeWalkDeps();
    connectivity.setOnline(false);
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    connectivity.setOnline(true);
    controller.checkIn(UJI_BRIDGE.id);
    await flushAsync();
    controller.retrySync();
    await flushAsync();
    expect(workbench.outboxBatches.length).toBeGreaterThanOrEqual(1);
    controller.dispose();
  });

  it("keeps the queued stamp when the outbox read itself fails after enqueue", async () => {
    const base = makeWalkDeps();
    const store = cloneWithOverride(base.guestStore, { readCheckInOutbox: () => Promise.reject(new Error("io")) });
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps: { ...base.deps, guestStore: store } });
    await flushAsync();
    controller.checkIn(UJI_BRIDGE.id);
    await flushAsync();
    expect(controller.snapshot().queuedPointIds.has(UJI_BRIDGE.id)).toBe(true);
    controller.dispose();
  });

  it("hydrates empty selection when the draft carries no valid clusters", async () => {
    const base = makeWalkDeps();
    const corrupt = { draftId: "route-walk-test", createdAt: "2026-01-01T00:00:00.000Z", pointIds: [], clustersJson: "not json at all" };
    const store = cloneWithOverride(base.guestStore, { readDraft: () => Promise.resolve(corrupt) });
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps: { ...base.deps, guestStore: store } });
    await flushAsync();
    expect(controller.snapshot().clusters).toEqual([]);
    expect(controller.snapshot().draftId).toBe("route-walk-test");
    controller.dispose();
  });

  it("uses wall-clock time when no clock injector is provided", async () => {
    const base = makeWalkDeps();
    const deps = { ...base.deps, now: undefined };
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    controller.checkIn(UJI_BRIDGE.id);
    await flushAsync();
    const stamped = base.workbench.outboxBatches[0]?.entries[0]?.checkedInAt ?? "";
    expect(stamped).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
    controller.dispose();
  });
});
