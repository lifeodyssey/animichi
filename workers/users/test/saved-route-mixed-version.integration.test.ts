import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { expectGuardRejection } from "./legacy-image-writer";
import { databaseDescribe, emptySavedRoutes, openUsersPrisma, type UsersSeam } from "./integration-db";
import {
  ROUTE_CASE,
  clockAfterLedgerWrite,
  heldCommit,
  ledgerRow,
  oldClaim,
  oldCommit,
  oldImageReplayId,
  routeIds,
  saveNew,
  saveNewWith,
} from "./saved-route-mixed-version-support";

/**
 * The rolling-upgrade races against real Postgres where the old image's own
 * UPDATE is rejected by the database guard. Each old write runs as the old
 * worker would, inside its own transaction; the rejection must roll its route
 * INSERT back with the ledger UPDATE, leaving exactly one route, the winner's,
 * on the audit connection. The other mixed-version races — where an old
 * reclaim fences a live attempt instead of raising — live in the dual-active
 * and rollback-recovery suites.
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

/** Race 1: the old image claims, the new image's takeover commits, and the
 * old holder then wakes — its late transaction must roll back whole. */
async function oldHolderWakesAfterTheTakeoverCommitted(): Promise<void> {
  const claimedAt = Date.now();
  const claimed = await oldClaim(oldImage, ROUTE_CASE, claimedAt);
  expect(claimed).toMatchObject({ state: "in_progress", result_id: null, attempt_id: null });
  const takeoverAt = await clockAfterLedgerWrite(audit, TAKEOVER_OFFSET_MS);
  const takeoverRoute = await saveNew(newImage, ROUTE_CASE, takeoverAt);
  expect(await routeIds(audit)).toEqual([takeoverRoute.id]);
  await expectGuardRejection(oldCommit(oldImage, ROUTE_CASE, claimedAt), /answered and immutable/);
  expect(await routeIds(audit)).toEqual([takeoverRoute.id]);
  const committed = await ledgerRow(audit);
  expect(committed).toMatchObject({
    state: "committed", result_id: takeoverRoute.id, attempt_id: null,
  });
  expect(typeof committed.created_at).toBe("string");
  const replayedAt = takeoverAt + 1_000;
  expect((await saveNew(newImage, ROUTE_CASE, replayedAt)).id).toBe(takeoverRoute.id);
  expect(await oldImageReplayId(audit, ROUTE_CASE)).toBe(takeoverRoute.id);
  expect(await routeIds(audit)).toEqual([takeoverRoute.id]);
}

/** Race 3: the old image claims, the new image's takeover is mid-flight, and
 * the old holder wakes in between — its commit must not steal the attempt. */
async function oldHolderWakesAgainstTheMidFlightTakeover(): Promise<void> {
  const claimedAt = Date.now();
  expect(await oldClaim(oldImage, ROUTE_CASE, claimedAt)).toMatchObject({ state: "in_progress", attempt_id: null });
  const takeoverAt = await clockAfterLedgerWrite(audit, TAKEOVER_OFFSET_MS);
  const holder = heldCommit(newImage);
  const holderSave = saveNewWith(newImage, holder.store, ROUTE_CASE, takeoverAt);
  const holderSettled = Promise.allSettled([holderSave]);
  try {
    await holder.committed;
    expect((await ledgerRow(audit)).attempt_id).toEqual(expect.any(String));
    await expectGuardRejection(oldCommit(oldImage, ROUTE_CASE, claimedAt), /must spend its attempt/);
    expect(await routeIds(audit)).toEqual([]);
    expect((await ledgerRow(audit)).state).toBe("in_progress");
    holder.release();
    const takeoverRoute = await holderSave;
    await holderSettled;
    expect(await routeIds(audit)).toEqual([takeoverRoute.id]);
    expect(await ledgerRow(audit)).toMatchObject({
      state: "committed", result_id: takeoverRoute.id, attempt_id: null,
    });
    const replayedAt = takeoverAt + 1_000;
    expect((await saveNew(newImage, ROUTE_CASE, replayedAt)).id).toBe(takeoverRoute.id);
    expect(await oldImageReplayId(audit, ROUTE_CASE)).toBe(takeoverRoute.id);
    expect(await routeIds(audit)).toEqual([takeoverRoute.id]);
  } finally {
    holder.release();
    await holderSettled;
  }
}

databaseDescribe("the mixed-version takeover guard", () => {
  it("rolls the old holder's late commit back behind the takeover's committed ledger", async () => {
    await oldHolderWakesAfterTheTakeoverCommitted();
  });

  it("spends the takeover's attempt: the old holder's late commit cannot win mid-flight", async () => {
    await oldHolderWakesAgainstTheMidFlightTakeover();
  });
});
