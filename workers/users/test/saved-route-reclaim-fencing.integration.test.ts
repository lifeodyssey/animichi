import type { SavedRoute } from "@animichi/contract";
import { afterAll, assert, beforeAll, beforeEach, expect, it } from "vitest";
import { databaseDescribe, emptySavedRoutes, openUsersPrisma, type UsersSeam } from "./integration-db";
import {
  ROUTE_CASE,
  clockAfterLedgerWrite,
  heldCommit,
  ledgerRow,
  oldCommit,
  oldImageReplayId,
  oldReclaim,
  routeIds,
  saveNew,
  saveNewWith,
} from "./saved-route-mixed-version-support";

/**
 * Race 2, the symmetric-fencing half: the new image A claims with attempt U1,
 * then the old image's stale reclaim clears that token because it knows no
 * attempt column. Whether A's late commit fires before or after the old
 * writer commits, A's atomic UPDATE must match zero rows and roll its route
 * INSERT back; the old writer's route is the only route, and both images
 * replay the same id.
 */
const TAKEOVER_OFFSET_MS = 60_000;

let oldImage: UsersSeam;
let newImage: UsersSeam;
let audit: UsersSeam;

beforeAll(async () => {
  oldImage = await openUsersPrisma();
  newImage = await openUsersPrisma();
  audit = await openUsersPrisma();
});

afterAll(async () => {
  await oldImage.dispose();
  await newImage.dispose();
  await audit.dispose();
});

beforeEach(async () => {
  await emptySavedRoutes(audit.prisma);
});

interface FencedClaim {
  readonly holder: ReturnType<typeof heldCommit>;
  readonly holderSave: Promise<SavedRoute>;
  readonly holderSettled: Promise<unknown>;
  readonly reclaimAt: number;
}

async function claimThenOldReclaim(): Promise<FencedClaim> {
  const claimedAt = Date.now();
  const holder = heldCommit(newImage);
  const holderSave = saveNewWith(newImage, holder.store, ROUTE_CASE, claimedAt);
  const holderSettled = Promise.allSettled([holderSave]);
  await holder.committed;
  const claimed = await ledgerRow(audit);
  expect(claimed).toMatchObject({ state: "in_progress", result_id: null });
  expect(typeof claimed.attempt_id).toBe("string");
  const reclaimAt = await clockAfterLedgerWrite(audit, TAKEOVER_OFFSET_MS);
  expect(await oldReclaim(oldImage, ROUTE_CASE, reclaimAt)).toEqual({ attempt_id: null });
  const handedOver = await ledgerRow(audit);
  expect(handedOver).toMatchObject({ state: "in_progress", attempt_id: null });
  const createdAt = handedOver.created_at;
  assert.isNotNull(createdAt, "reclaim did not stamp created_at");
  expect(new Date(createdAt).getTime()).toBe(reclaimAt);
  return { holder, holderSave, holderSettled, reclaimAt };
}

async function assertNewLateCommitLoses(
  claim: FencedClaim,
  expectedRoutes: string[],
): Promise<void> {
  claim.holder.release();
  await expect(claim.holderSave).rejects.toMatchObject({ code: "IDEMPOTENCY_IN_FLIGHT", status: 409 });
  await claim.holderSettled;
  expect(await routeIds(audit)).toEqual(expectedRoutes);
}

async function assertCommittedReplay(claim: FencedClaim, oldRoute: SavedRoute): Promise<void> {
  expect(await routeIds(audit)).toEqual([oldRoute.id]);
  expect(await ledgerRow(audit)).toMatchObject({
    state: "committed", result_id: oldRoute.id, attempt_id: null,
  });
  const replayedAt = claim.reclaimAt + 1_000;
  expect((await saveNew(newImage, ROUTE_CASE, replayedAt)).id).toBe(oldRoute.id);
  expect(await oldImageReplayId(audit, ROUTE_CASE)).toBe(oldRoute.id);
  expect(await routeIds(audit)).toEqual([oldRoute.id]);
}

async function releaseClaim(claim: FencedClaim): Promise<void> {
  claim.holder.release();
  await claim.holderSettled;
}

databaseDescribe("the symmetric reclaim fencing", () => {
  it("rolls the new image's late commit back when it fires before the old writer commits", async () => {
    const claim = await claimThenOldReclaim();
    try {
      await assertNewLateCommitLoses(claim, []);
      const oldRoute = await oldCommit(oldImage, ROUTE_CASE, claim.reclaimAt);
      await assertCommittedReplay(claim, oldRoute);
    } finally {
      await releaseClaim(claim);
    }
  });

  it("rolls the new image's late commit back when the old writer commits first", async () => {
    const claim = await claimThenOldReclaim();
    try {
      const oldRoute = await oldCommit(oldImage, ROUTE_CASE, claim.reclaimAt);
      expect(await routeIds(audit)).toEqual([oldRoute.id]);
      await assertNewLateCommitLoses(claim, [oldRoute.id]);
      await assertCommittedReplay(claim, oldRoute);
    } finally {
      await releaseClaim(claim);
    }
  });
});
