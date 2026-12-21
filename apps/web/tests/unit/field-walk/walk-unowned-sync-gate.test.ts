/**
 * SUT: the no-authorized-stops sync gate (Devin review r9 finding 1) — when
 * `/walk/<id>` fails ownership (loadRoute answers nothing and no matching
 * guest draft exists), the walk has ZERO clusters, and a shared browser must
 * never replay the previous account's queued check-ins under the current
 * session's bearer: no sync on hydrate, none on reconnect, none on retry.
 * Differential: before the gate, hydration's unconditional enqueueSync
 * replayed the predecessor's stamps with the wrong identity.
 */

import { describe, expect, it } from "vitest";
import { createWalkController } from "../../../src/components/field-walk/lib/walk-controller";
import { flushAsync, makeWalkDeps, UJI_BRIDGE, WALK_ROUTE_ID } from "./walk-fixtures";
import type { WalkTestDeps } from "./walk-fixtures";

const UNOWNED = "route-unowned";

function rigWithPredecessorStamp(): WalkTestDeps {
  const rig = makeWalkDeps({
    draft: false,
    outbox: [{ entryId: "entry-pred", pointId: UJI_BRIDGE.id, checkedInAt: "2026-12-21T00:00:00.000Z", photoKey: undefined, note: undefined, routeId: UNOWNED }],
  });
    rig.deps = { ...rig.deps, loadRoute: () => Promise.resolve(undefined) };
  return rig;
}

function expectZeroSyncs(rig: WalkTestDeps): void {
  expect(rig.workbench.outboxBatches).toHaveLength(0);
}

describe("no-authorized-stops sync gate", () => {
  it("an unowned route never syncs the predecessor's queued check-ins", async () => {
    const rig = rigWithPredecessorStamp();
    const controller = createWalkController({ routeId: UNOWNED, deps: rig.deps });
    await flushAsync();
    expect(controller.snapshot().clusters).toHaveLength(0);
    expectZeroSyncs(rig);
    controller.dispose();
  });

  it("reconnect and retrySync still fire zero syncs on the empty walk", async () => {
    const rig = rigWithPredecessorStamp();
    const controller = createWalkController({ routeId: UNOWNED, deps: rig.deps });
    await flushAsync();
    rig.connectivity.setOnline(false);
    rig.connectivity.setOnline(true);
    await flushAsync();
    controller.retrySync();
    await flushAsync();
    expectZeroSyncs(rig);
    expect((await rig.guestStore.readCheckInOutbox()).length).toBe(1);
    controller.dispose();
  });

  it("the empty walk surfaces none of the predecessor's queued stamps", async () => {
    const rig = rigWithPredecessorStamp();
    const controller = createWalkController({ routeId: UNOWNED, deps: rig.deps });
    await flushAsync();
    expect(controller.snapshot().pendingOutboxCount).toBe(0);
    expect(controller.snapshot().queuedPointIds.size).toBe(0);
    controller.dispose();
  });

  it("an owned route with loaded stops still replays its own stamps", async () => {
    const rig = makeWalkDeps({
      outbox: [{ entryId: "entry-own", pointId: UJI_BRIDGE.id, checkedInAt: "2026-12-21T00:00:00.000Z", photoKey: undefined, note: undefined, routeId: WALK_ROUTE_ID }],
    });
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps: rig.deps });
    await flushAsync();
    expect(controller.snapshot().clusters.length).toBeGreaterThan(0);
    expect(rig.workbench.outboxBatches.length).toBeGreaterThan(0);
    controller.dispose();
  });
});
