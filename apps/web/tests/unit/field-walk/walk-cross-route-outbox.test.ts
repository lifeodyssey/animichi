/**
 * SUT: the cross-walk outbox boundary (Devin review r6 finding 2) — the
 * outbox is browser-wide, so a stamp minted offline inside walk A must never
 * upload under walk B's device key, must stay queued while walk B replays,
 * and must still replay cleanly under walk A's own key when the walker
 * returns to walk A. Differential: before scoping, every queued entry
 * replayed under the open walk's key and was dropped from the store.
 */

import { describe, expect, it } from "vitest";
import { createWalkController } from "../../../src/components/field-walk/lib/walk-controller";
import { flushAsync, makeWalkDeps, UJI_BRIDGE, WALK_ROUTE_ID } from "./walk-fixtures";
import type { WalkTestDeps } from "./walk-fixtures";

const WALK_B_ID = "route-walk-b";

/* The honest mountain sequence: stamp offline inside walk A, walk away
 * while still offline (the controller closes), and only THEN the phone
 * regains connectivity — inside whatever walk is open now. */
async function stampOfflineInWalkA(rig: WalkTestDeps): Promise<void> {
  const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps: rig.deps });
  await flushAsync();
  rig.connectivity.setOnline(false);
  controller.checkIn(UJI_BRIDGE.id);
  await flushAsync();
  controller.dispose();
}

function expectStampQueuedForWalkA(rig: WalkTestDeps): void {
  expect(rig.workbench.outboxBatches).toHaveLength(0);
}

describe("cross-walk outbox scoping", () => {
  it("walk B never uploads walk A's stamp and never removes it from the outbox", async () => {
    const rig = makeWalkDeps();
    await stampOfflineInWalkA(rig);
    expectStampQueuedForWalkA(rig);
    rig.connectivity.setOnline(true);
    const walkB = createWalkController({ routeId: WALK_B_ID, deps: rig.deps });
    await flushAsync();
    expect(walkB.snapshot().pendingOutboxCount).toBe(0);
    walkB.dispose();
    for (const batch of rig.workbench.outboxBatches) {
      expect(batch.deviceId).not.toBe(`walk-device:${WALK_B_ID}`);
    }
    const remaining = await rig.guestStore.readCheckInOutbox();
    expect(remaining.map((entry) => entry.pointId)).toEqual([UJI_BRIDGE.id]);
  });

  it("walk A's stamp replays under walk A's own key on return", async () => {
    const rig = makeWalkDeps();
    await stampOfflineInWalkA(rig);
    rig.connectivity.setOnline(true);
    const walkB = createWalkController({ routeId: WALK_B_ID, deps: rig.deps });
    await flushAsync();
    walkB.dispose();
    const walkA2 = createWalkController({ routeId: WALK_ROUTE_ID, deps: rig.deps });
    await flushAsync();
    const keys = rig.workbench.outboxBatches.map((batch) => batch.deviceId);
    expect(keys).toContain(`walk-device:${WALK_ROUTE_ID}`);
    expect(keys).not.toContain(`walk-device:${WALK_B_ID}`);
    expect(await rig.guestStore.readCheckInOutbox()).toEqual([]);
    expect(walkA2.snapshot().syncedPointIds.has(UJI_BRIDGE.id)).toBe(true);
    walkA2.dispose();
  });

  it("walk B's display never counts walk A's queued stamps as its own", async () => {
    const rig = makeWalkDeps();
    await stampOfflineInWalkA(rig);
    const walkB = createWalkController({ routeId: WALK_B_ID, deps: rig.deps });
    await flushAsync();
    expect(walkB.snapshot().queuedPointIds.has(UJI_BRIDGE.id)).toBe(false);
    expect(walkB.snapshot().pendingOutboxCount).toBe(0);
    walkB.dispose();
  });
});
