import type { SavedRoute, SaveSavedRouteInput } from "@animichi/contract";
import { assert } from "vitest";
import { NeonAtomicCommitStore } from "../src/adapters/neon-atomic-commit";
import { NeonIdempotencyStore } from "../src/adapters/neon-idempotency-store";
import { saveSavedRouteIdempotent } from "../src/application/save-saved-route-idempotent";
import { canonicalFingerprint } from "../src/domain/saved-route-idempotency";
import { fakeUsersPrisma, ledgerKey, type FakeLedgerRow, type FakeUsersPrisma } from "./fake-users-prisma";
import { instantPause } from "./instant-pause";

export const OP = "saveSavedRoute";
export const NOW = 1_752_933_600_000; // 2026-07-13T04:00:00.000Z
export const RETENTION_MS = 86_400_000;
export const INPUT: SaveSavedRouteInput = { title: "Tokyo", point_ids: ["p1", "p2"], status: "saved" };
export const KEY = "key-001";
/** A committed ledger carries a real SavedRoute snapshot, ids included. */
export const ROUTE_ID = "00000000-0000-4000-8000-000000000001";
export const fixedClock = { now: () => NOW, sleep: instantPause };

/** Let a rejected promise's microtask fully settle before the test returns, so
 * vitest-pool-workers does not double-report a caught rejection as unhandled. */
export function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function stores(store: FakeUsersPrisma) {
  return {
    atomicStore: new NeonAtomicCommitStore(store.prisma),
    idemStore: new NeonIdempotencyStore(store.prisma),
  };
}

export function seededLedger(overrides: Partial<FakeLedgerRow> = {}): FakeLedgerRow {
  return {
    owner_user_id: "user-a", op: OP, key: KEY,
    fingerprint: canonicalFingerprint(INPUT), state: "in_progress",
    result: null, result_id: null,
    created_at: new Date(NOW).toISOString(),
    expires_at: new Date(NOW + RETENTION_MS).toISOString(),
    attempt_id: null,
    ...overrides,
  };
}

export function seed(store: FakeUsersPrisma, overrides: Partial<FakeLedgerRow> = {}): void {
  const row = seededLedger(overrides);
  store.idemRows.set(ledgerKey(row.owner_user_id, row.op, row.key), row);
}

export function singleLedger(store: FakeUsersPrisma): FakeLedgerRow {
  const row = [...store.idemRows.values()][0];
  assert.isDefined(row, "expected one idempotency ledger row");
  return row;
}

export async function save(
  store: FakeUsersPrisma,
  userId: string,
  input: SaveSavedRouteInput,
  key: string,
  opts: Parameters<typeof saveSavedRouteIdempotent>[5] = fixedClock,
): Promise<SavedRoute> {
  const { atomicStore, idemStore } = stores(store);
  return saveSavedRouteIdempotent(atomicStore, idemStore, userId, input, key, opts);
}

export { fakeUsersPrisma };
