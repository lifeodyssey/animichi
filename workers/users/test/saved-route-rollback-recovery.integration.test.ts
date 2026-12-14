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

const TIMEOUT_OFFSET_MS = 60_000;
const RETENTION_OFFSET_MS = 90_000_000;

function beforeRouteInterruptStore(): AtomicCommitStore {
  return {
    insertRouteAndCommit: () => Promise.reject(new Error("simulated interruption before route write")),
  };
}

function afterLedgerRollbackStore(seam: UsersSeam): AtomicCommitStore {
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
      expect(updated).toHaveLength(1);
      throw new Error("simulated rollback after route insert and ledger update");
    }),
  };
}

async function assertOldImageRecovery(
  store: AtomicCommitStore,
  expectedInterruption: RegExp,
  offsetMs: number,
): Promise<void> {
  const claimedAt = Date.now();
  await expect(
    saveNewWith(newImage, store, ROUTE_CASE, claimedAt),
  ).rejects.toThrow(expectedInterruption);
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

async function assertBeforeRouteRecovery(offsetMs: number): Promise<void> {
  await assertOldImageRecovery(
    beforeRouteInterruptStore(),
    /simulated interruption before route write/,
    offsetMs,
  );
}

async function assertAfterLedgerRollbackRecovery(offsetMs: number): Promise<void> {
  await assertOldImageRecovery(
    afterLedgerRollbackStore(newImage),
    /simulated rollback after route insert and ledger update/,
    offsetMs,
  );
}

databaseDescribe("rollback recovery to the old image", () => {
  it("recovers an interruption before any route write past the 10s timeout", async () => {
    await assertBeforeRouteRecovery(TIMEOUT_OFFSET_MS);
  });

  it("recovers an interruption before any route write past the 24h expiry", async () => {
    await assertBeforeRouteRecovery(RETENTION_OFFSET_MS);
  });

  it("recovers a rolled-back route insert and ledger update past the 10s timeout", async () => {
    await assertAfterLedgerRollbackRecovery(TIMEOUT_OFFSET_MS);
  });

  it("recovers a rolled-back route insert and ledger update past the 24h expiry", async () => {
    await assertAfterLedgerRollbackRecovery(RETENTION_OFFSET_MS);
  });
});
