import { SavedRoute, type SaveSavedRouteInput } from "@animichi/contract";
import { assert } from "vitest";
import { NeonAtomicCommitStore } from "../src/adapters/neon-atomic-commit";
import { NeonIdempotencyStore } from "../src/adapters/neon-idempotency-store";
import { firstRow } from "../src/adapters/neon-saved-route-repo";
import { saveSavedRouteIdempotent, type AtomicCommitStore } from "../src/application/save-saved-route-idempotent";
import { SAVED_ROUTE_OP, canonicalFingerprint, retentionExpiry } from "../src/domain/saved-route-idempotency";
import { oldClaimPlan, oldImageCommit, oldReclaimPlan } from "./legacy-image-writer";
import type { UsersSeam } from "./integration-db";

/** One mixed-version scenario's ledger key and payload. */
export interface RouteCase {
  readonly key: string;
  readonly input: SaveSavedRouteInput;
}

export const OWNER = "user-a";

export const ROUTE_CASE: RouteCase = {
  key: "mixed-version-key",
  input: { title: "Kyoto", point_ids: ["p1"], status: "saved" },
};

export function claimParams(routeCase: RouteCase, now: number) {
  return {
    ownerUserId: OWNER, op: SAVED_ROUTE_OP, key: routeCase.key,
    fingerprint: canonicalFingerprint(routeCase.input), expiresAt: retentionExpiry(now),
  };
}

export function saveNew(seam: UsersSeam, routeCase: RouteCase, now: number): Promise<SavedRoute> {
  return saveNewWith(seam, new NeonAtomicCommitStore(seam.prisma), routeCase, now);
}

export function saveNewWith(
  seam: UsersSeam,
  atomicStore: AtomicCommitStore,
  routeCase: RouteCase,
  now: number,
): Promise<SavedRoute> {
  return saveSavedRouteIdempotent(
    atomicStore, new NeonIdempotencyStore(seam.prisma), OWNER, routeCase.input, routeCase.key,
    { now: () => now },
  );
}

export function oldClaim(seam: UsersSeam, routeCase: RouteCase, now: number) {
  return firstRow(seam.prisma.executor, oldClaimPlan(seam.prisma, claimParams(routeCase, now)));
}

export function oldReclaim(seam: UsersSeam, routeCase: RouteCase, now: number) {
  return firstRow(seam.prisma.executor, oldReclaimPlan(seam.prisma, claimParams(routeCase, now), now));
}

export function oldCommit(seam: UsersSeam, routeCase: RouteCase, now: number): Promise<SavedRoute> {
  return oldImageCommit(seam.prisma, {
    userId: OWNER, input: routeCase.input, now,
    ownerUserId: OWNER, op: SAVED_ROUTE_OP, key: routeCase.key,
  });
}

export async function routeIds(seam: UsersSeam): Promise<string[]> {
  const rows = await seam.prisma.executor.query(
    seam.prisma.builder.public.saved_routes.select("id").build(),
  );
  return rows.map((row) => row.id);
}

export async function ledgerRow(seam: UsersSeam) {
  const rows = await seam.prisma.executor.query(
    seam.prisma.builder.public.saved_route_idempotency
      .select("state", "result_id", "attempt_id", "created_at")
      .build(),
  );
  assert.equal(rows.length, 1, "expected one idempotency ledger row, found " + String(rows.length));
  const [row] = rows;
  assert.isDefined(row, "expected one idempotency ledger row");
  return row;
}

/** Advance a test action's clock from the row's database-returned `created_at`,
 * never from this process's `Date.now()` compared with the DB clock. */
export async function clockAfterLedgerWrite(seam: UsersSeam, offsetMs: number): Promise<number> {
  const row = await ledgerRow(seam);
  const createdAt = row.created_at;
  assert.isNotNull(createdAt, "ledger row has no created_at");
  return new Date(createdAt).getTime() + offsetMs;
}

/** The old image's replay: read the committed snapshot by composite key. */
export async function oldImageReplayId(seam: UsersSeam, routeCase: RouteCase): Promise<string> {
  const rows = await seam.prisma.executor.query(
    seam.prisma.builder.public.saved_route_idempotency
      .select("result", "result_id")
      .where((fields, fns) => fns.eq(fields.owner_user_id, OWNER))
      .where((fields, fns) => fns.eq(fields.op, SAVED_ROUTE_OP))
      .where((fields, fns) => fns.eq(fields.key, routeCase.key))
      .build(),
  );
  const [row] = rows;
  assert.isDefined(row, "expected one idempotency ledger row for old-image replay");
  const parsed = SavedRoute.safeParse(row.result);
  assert.isTrue(parsed.success, "the old image's replay did not find the committed route snapshot");
  assert.equal(parsed.data.id, row.result_id, "the old image's replay did not find the committed route snapshot");
  return parsed.data.id;
}

export interface Signal {
  readonly opened: Promise<void>;
  readonly open: () => void;
}

export function signal(): Signal {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { opened, open };
}

export interface HeldCommit {
  readonly store: AtomicCommitStore;
  readonly committed: Promise<void>;
  readonly release: () => void;
}

/** A commit held until released, so the ledger can be inspected or written by
 * the old image while the new image's own commit has not landed. */
export function heldCommit(seam: UsersSeam): HeldCommit {
  const committed = signal();
  const released = signal();
  const realCommit = new NeonAtomicCommitStore(seam.prisma);
  const store: AtomicCommitStore = {
    insertRouteAndCommit: async (params) => {
      committed.open();
      await released.opened;
      return realCommit.insertRouteAndCommit(params);
    },
  };
  return { store, committed: committed.opened, release: released.open };
}
