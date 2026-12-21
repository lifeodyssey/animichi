/**
 * SUT: `createWalkController` — the mountain offline scenario end to end at
 * the headless seam: drop connectivity, stamp the hanko (queued + persisted
 * in the outbox), restore connectivity, watch the replay drain the outbox
 * while the stamp survives. Plus the reload, rejection and idempotency
 * contracts.
 */

import { describe, expect, it } from "vitest";
import { createWalkController } from "../../../src/components/field-walk/lib/walk-controller";
import type { WalkController } from "../../../src/components/field-walk/lib/walk-controller";
import { flushAsync, makeWalkDeps, UJI_BRIDGE, WALK_ROUTE_ID } from "./walk-fixtures";
import type { WalkTestDeps } from "./walk-fixtures";

function startController(rig: WalkTestDeps): WalkController {
  return createWalkController({ routeId: WALK_ROUTE_ID, deps: rig.deps });
}

async function stampOffline(rig: WalkTestDeps, controller: WalkController): Promise<void> {
  rig.connectivity.setOnline(false);
  controller.checkIn(UJI_BRIDGE.id);
  await flushAsync();
}

async function expectQueuedOffline(rig: WalkTestDeps, controller: WalkController): Promise<void> {
  expect(controller.snapshot().queuedPointIds.has(UJI_BRIDGE.id)).toBe(true);
  expect(controller.snapshot().pendingOutboxCount).toBe(1);
  expect((await rig.guestStore.readCheckInOutbox()).map((entry) => entry.pointId)).toEqual([UJI_BRIDGE.id]);
}

function expectDrainedSynced(rig: WalkTestDeps, controller: WalkController): void {
  expect(rig.workbench.outboxBatches).toHaveLength(1);
  expect(controller.snapshot().pendingOutboxCount).toBe(0);
  expect(controller.snapshot().queuedPointIds.has(UJI_BRIDGE.id)).toBe(false);
  expect(controller.snapshot().syncedPointIds.has(UJI_BRIDGE.id)).toBe(true);
}

describe("walk controller mountain offline scenario", () => {
  it("queues the hanko offline, replays on reconnect, keeps the stamp", async () => {
    const rig = makeWalkDeps();
    const controller = startController(rig);
    await flushAsync();
    await stampOffline(rig, controller);
    await expectQueuedOffline(rig, controller);
    rig.connectivity.setOnline(true);
    await flushAsync();
    expectDrainedSynced(rig, controller);
    controller.dispose();
  });

  it("stays queued when the server rejects the entry and replays it later", async () => {
    const rig = makeWalkDeps({ failSyncEntry: () => "temporary" });
    const controller = startController(rig);
    await flushAsync();
    await stampOffline(rig, controller);
    rig.connectivity.setOnline(true);
    await flushAsync();
    expect(controller.snapshot().queuedPointIds.has(UJI_BRIDGE.id)).toBe(true);
    expect((await rig.guestStore.readCheckInOutbox())).toHaveLength(1);
    controller.dispose();
  });

  it("ignores a double-tap offline: exactly one outbox entry per point", async () => {
    /* The idempotency invariant only means anything offline: online the
     * replay drains the entry before the second tap lands, so the test
     * drops connectivity first and the outbox must stay length 1. */
    const rig = makeWalkDeps();
    const controller = startController(rig);
    await flushAsync();
    rig.connectivity.setOnline(false);
    controller.checkIn(UJI_BRIDGE.id);
    controller.checkIn(UJI_BRIDGE.id);
    await flushAsync();
    expect((await rig.guestStore.readCheckInOutbox())).toHaveLength(1);
    expect(controller.snapshot().queuedPointIds.has(UJI_BRIDGE.id)).toBe(true);
    expect(controller.snapshot().pendingOutboxCount).toBe(1);
    controller.dispose();
  });
});

function persistedEntry() {
  return { entryId: "entry-persisted", pointId: UJI_BRIDGE.id, checkedInAt: "2026-12-21T00:00:00.000Z", photoKey: undefined, note: undefined, routeId: WALK_ROUTE_ID };
}

describe("walk controller reload and connectivity contracts", () => {
  it("hydrates a persisted outbox as queued stamps, syncs once online", async () => {
    const rig = makeWalkDeps({ outbox: [persistedEntry()] });
    rig.connectivity.setOnline(false);
    const controller = startController(rig);
    await flushAsync();
    expect(controller.snapshot().queuedPointIds.has(UJI_BRIDGE.id)).toBe(true);
    expect(controller.snapshot().pendingOutboxCount).toBe(1);
    rig.connectivity.setOnline(true);
    await flushAsync();
    expect(controller.snapshot().syncedPointIds.has(UJI_BRIDGE.id)).toBe(true);
    expect(controller.snapshot().pendingOutboxCount).toBe(0);
    controller.dispose();
  });

  it("hydrates the guest draft clusters and selects the first stop", async () => {
    const rig = makeWalkDeps();
    const controller = startController(rig);
    await flushAsync();
    expect(controller.snapshot().clusters).toHaveLength(3);
    expect(controller.snapshot().selection?.pointId).toBe("point-keihan-uji");
    expect(controller.snapshot().draftId).toBe("route-walk-test");
    controller.dispose();
  });

  it("never replays while offline even when a sync is requested", async () => {
    const rig = makeWalkDeps();
    const controller = startController(rig);
    await flushAsync();
    rig.connectivity.setOnline(false);
    controller.checkIn(UJI_BRIDGE.id);
    controller.retrySync();
    await flushAsync();
    expect(rig.workbench.outboxBatches).toHaveLength(0);
    expect(controller.snapshot().pendingOutboxCount).toBe(1);
    controller.dispose();
  });
});
