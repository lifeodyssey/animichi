import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { firstRow, insertSavedRoutePlan, toSavedRoute } from "../src/adapters/neon-saved-route-repo";
import type { AtomicCommitStore } from "../src/application/save-saved-route-idempotent";
import { databaseDescribe, emptySavedRoutes, openUsersPrisma, type UsersSeam } from "./integration-db";
import {
  ROUTE_CASE,
  clockAfterLedgerWrite,
  ledgerRow,
  oldCommit,
  oldImageReplayId,
  oldReclaim,
  routeIds,
  saveNew,
  saveNewWith,
} from "./saved-route-mixed-version-support";

/**
 * Rollback recovery after a tokened claim is left behind. The old image is
 * restored mid-rollout: its reclaim clears the token via the guard's fencing
 * branch, then its own commit saves the route. Both the 10 s timeout and the
 * 24 h retention-expiry paths must recover, and the old and new images must
 * replay the same route id from the one committed row.
 */
type Interruption = "before-route" | "after-ledger-update";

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

function interruptedStore(seam: UsersSeam, mode: Interruption): AtomicCommitStore {
  if (mode === "before-route") {
    return {
      insertRouteAndCommit: () => Promise.reject(new Error("simulated interruption before route write")),
    };
  }
  return {
    insertRouteAndCommit: async (params) => seam.prisma.transaction(async (tx) => {
      const row = await firstRow(tx, insertSavedRoutePlan(seam.prisma.builder, {
        user_id: params.userId, title: params.input.title, point_ids: params.input.point_ids,
        status: params.input.status, saved_at: params.savedAt,
        updated_at: new Date(params.now).toISOString(),
      }));
      if (row === undefined) throw new Error("saved route insert returned no row");
      const snapshot = toSavedRoute(row);
      const updated = await tx.query(seam.prisma.builder.public.saved_route_idempotency
        .update({ state: "committed", result: snapshot, result_id: snapshot.id, attempt_id: null })
        .where((fields, fns) => fns.eq(fields.owner_user_id, params.ownerUserId))
        .where((fields, fns) => fns.eq(fields.op, params.op))
        .where((fields, fns) => fns.eq(fields.key, params.key))
        .where((fields, fns) => fns.eq(fields.state, "in_progress"))
        .where((fields, fns) => fns.eq(fields.attempt_id, params.attemptId))
        .returning("key")
        .build());
      if (updated.length !== 1) throw new Error("interrupted ledger update matched no row");
      throw new Error("simulated rollback after route insert and ledger update");
    }),
  };
}

async function assertRecovery(mode: Interruption, offsetMs: number): Promise<void> {
  const claimedAt = Date.now();
  await expect(
    saveNewWith(newImage, interruptedStore(newImage, mode), ROUTE_CASE, claimedAt),
  ).rejects.toThrow(/simulated (interruption before route write|rollback after route insert and ledger update)/);
  const interrupted = await ledgerRow(audit);
  expect(interrupted).toMatchObject({ state: "in_progress", result_id: null });
  expect(typeof interrupted.attempt_id).toBe("string");
  expect(await routeIds(audit)).toEqual([]);
  const recoveryAt = await clockAfterLedgerWrite(audit, offsetMs);
  expect(await oldReclaim(oldImage, ROUTE_CASE, recoveryAt)).toEqual({ attempt_id: null });
  const oldRoute = await oldCommit(oldImage, ROUTE_CASE, recoveryAt);
  expect(await routeIds(audit)).toEqual([oldRoute.id]);
  expect(await ledgerRow(audit)).toMatchObject({
    state: "committed", result_id: oldRoute.id, attempt_id: null,
  });
  const replayAt = recoveryAt + 1_000;
  expect((await saveNew(newImage, ROUTE_CASE, replayAt)).id).toBe(oldRoute.id);
  expect(await oldImageReplayId(audit, ROUTE_CASE)).toBe(oldRoute.id);
  expect(await routeIds(audit)).toEqual([oldRoute.id]);
}

databaseDescribe("rollback recovery to the old image", () => {
  it("recovers an interruption before any route write past the 10s timeout", async () => {
    await assertRecovery("before-route", 60_000);
  });

  it("recovers an interruption before any route write past the 24h expiry", async () => {
    await assertRecovery("before-route", 90_000_000);
  });

  it("recovers a rolled-back route insert and ledger update past the 10s timeout", async () => {
    await assertRecovery("after-ledger-update", 60_000);
  });

  it("recovers a rolled-back route insert and ledger update past the 24h expiry", async () => {
    await assertRecovery("after-ledger-update", 90_000_000);
  });
});
