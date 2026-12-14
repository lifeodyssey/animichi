import type { SaveSavedRouteInput, SavedRoute } from "@animichi/contract";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { NeonAtomicCommitStore } from "../src/adapters/neon-atomic-commit";
import { NeonIdempotencyStore } from "../src/adapters/neon-idempotency-store";
import { saveSavedRouteIdempotent } from "../src/application/save-saved-route-idempotent";
import { SAVED_ROUTE_OP, canonicalFingerprint, retentionExpiry } from "../src/domain/saved-route-idempotency";
import { firstRow } from "../src/adapters/neon-saved-route-repo";
import { oldClaimPlan, oldImageCommit, oldReclaimPlan } from "./legacy-image-writer";
import { databaseDescribe, emptySavedRoutes, openUsersPrisma, type UsersSeam } from "./integration-db";

/**
 * The other half of the mixed-version contract: the database-side guard must
 * police takeover writers without breaking the old image's own retirement —
 * rows it claims carry no attempt token, and every guard rule is written to
 * leave attempt-null rows alone. These flows run the old image's statements
 * end to end over the migrated database, with no new-image writer in the
 * race, and then read the result back through the new image: a claim that
 * commits, and a stale claim a second old writer reclaims, must both land
 * exactly one route.
 */
const KEY = "legacy-flow-key";
const INPUT: SaveSavedRouteInput = { title: "Osaka", point_ids: ["p1"], status: "saved" };
/** Past the 10 s liveness window, with margin for clock skew between this
 * process and the suite's Postgres — the old claim's `created_at` is the
 * database clock's, not the test's. */
const RECLAIM_OFFSET_MS = 60_000;

let oldImage: UsersSeam;
let secondOldImage: UsersSeam;
let audit: UsersSeam;

beforeAll(async () => {
  oldImage = await openUsersPrisma();
  secondOldImage = await openUsersPrisma();
  audit = await openUsersPrisma();
});

afterAll(async () => {
  await oldImage.dispose();
  await secondOldImage.dispose();
  await audit.dispose();
});

beforeEach(async () => {
  await emptySavedRoutes(audit.prisma);
});

function claimParams(now: number) {
  return {
    ownerUserId: "user-a", op: SAVED_ROUTE_OP, key: KEY,
    fingerprint: canonicalFingerprint(INPUT), expiresAt: retentionExpiry(now),
  };
}

function oldCommit(seam: UsersSeam, now: number): Promise<SavedRoute> {
  return oldImageCommit(seam.prisma, {
    userId: "user-a", input: INPUT, now,
    ownerUserId: "user-a", op: SAVED_ROUTE_OP, key: KEY,
  });
}

async function routeIds(): Promise<string[]> {
  const rows = await audit.prisma.executor.query(audit.prisma.builder.public.saved_routes.select("id").build());
  return rows.map((row) => row.id);
}

async function ledgerRow(): Promise<{ state: string; result_id: string | null; attempt_id: string | null }> {
  const rows = await audit.prisma.executor.query(
    audit.prisma.builder.public.saved_route_idempotency.select("state", "result_id", "attempt_id").build(),
  );
  if (rows.length !== 1) throw new Error("expected one idempotency ledger row, found " + String(rows.length));
  const [row] = rows;
  if (row === undefined) throw new Error("expected one idempotency ledger row");
  return row;
}

/** A new-image save: the reader the rolled-out future presents to the row. */
function newImageSave(seam: UsersSeam, now: number): Promise<SavedRoute> {
  return saveSavedRouteIdempotent(
    new NeonAtomicCommitStore(seam.prisma), new NeonIdempotencyStore(seam.prisma), "user-a", INPUT, KEY,
    { now: () => now },
  );
}

databaseDescribe("the old image's own flow over the migrated database", () => {
  it("claims, commits, and answers a new-image replay with the same route", async () => {
    const now = Date.now();
    const claimed = await firstRow(oldImage.prisma.executor, oldClaimPlan(oldImage.prisma, claimParams(now)));
    expect(claimed).toMatchObject({ state: "in_progress", result_id: null, attempt_id: null });
    const route = await oldCommit(oldImage, now);
    expect(await routeIds()).toEqual([route.id]);
    expect(await ledgerRow()).toEqual({ state: "committed", result_id: route.id, attempt_id: null });
    // The row the old image committed answers the new image's replay — one
    // route, no second write.
    const replayed = await newImageSave(audit, now + RECLAIM_OFFSET_MS);
    expect(replayed.id).toBe(route.id);
    expect(await routeIds()).toEqual([route.id]);
  });

  it("lets a second old writer reclaim a stale old claim and commit over it", async () => {
    const now = Date.now();
    const reclaimAt = now + RECLAIM_OFFSET_MS;
    await firstRow(oldImage.prisma.executor, oldClaimPlan(oldImage.prisma, claimParams(now)));
    // The old image's reclaim refreshes the row without rotating any attempt
    // — allowed exactly because the row never carried one.
    const reclaimed = await firstRow(
      secondOldImage.prisma.executor,
      oldReclaimPlan(secondOldImage.prisma, claimParams(reclaimAt), reclaimAt),
    );
    expect(reclaimed).toMatchObject({ attempt_id: null });
    const route = await oldCommit(secondOldImage, reclaimAt);
    expect(await routeIds()).toEqual([route.id]);
    expect(await ledgerRow()).toEqual({ state: "committed", result_id: route.id, attempt_id: null });
  });
});
