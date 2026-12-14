import type { SaveSavedRouteInput, SavedRoute } from "@animichi/contract";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { NeonAtomicCommitStore } from "../src/adapters/neon-atomic-commit";
import { NeonIdempotencyStore } from "../src/adapters/neon-idempotency-store";
import { saveSavedRouteIdempotent, type AtomicCommitStore } from "../src/application/save-saved-route-idempotent";
import { instantPause } from "./instant-pause";
import { databaseDescribe, emptySavedRoutes, openUsersPrisma, type UsersSeam } from "./integration-db";

/**
 * The takeover race against real Postgres: the stalled holder claims, stalls
 * past the liveness window; the takeover reclaims and commits; the holder then
 * wakes and attempts its late commit. Each save runs on its own connection, as
 * each Worker request has. Compare-and-commit must roll the late transaction
 * back, so the database ends with exactly ONE route — the takeover's — and
 * the ledger still committed to it.
 *
 * The second timing is the one that makes the compare half observable on its
 * own: the takeover is held BEFORE its commit, so the stalled holder wakes
 * against a ledger row that is still the takeover's in-flight claim — no
 * committed row exists to answer with, so the holder must be rejected on the
 * attempt comparison alone, and the takeover then commits the one route.
 *
 * Before the fix the first test reproduces the duplicate: the holder's late
 * INSERT landed behind the takeover's committed ledger row.
 */
const NOW = 1_752_933_600_000;
const KEY = "takeover-key";
const INPUT: SaveSavedRouteInput = { title: "Tokyo", point_ids: ["p1", "p2"], status: "saved" };
/** One tick past the 10 s liveness window (IDEMPOTENCY_EXECUTION_TIMEOUT_MS). */
const TAKEOVER_AT = NOW + 11_000;

let first: UsersSeam;
let second: UsersSeam;

beforeAll(async () => {
  first = await openUsersPrisma();
  second = await openUsersPrisma();
});

afterAll(async () => {
  await first.dispose();
  await second.dispose();
});

beforeEach(async () => {
  await emptySavedRoutes(first.prisma);
});

function signal() {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

function save(seam: UsersSeam, atomicStore: AtomicCommitStore, now: number): Promise<SavedRoute> {
  return saveSavedRouteIdempotent(
    atomicStore, new NeonIdempotencyStore(seam.prisma), "user-a", INPUT, KEY,
    { now: () => now, sleep: instantPause },
  );
}

async function countRoutes(): Promise<number> {
  return (await first.prisma.executor.query(first.prisma.builder.public.saved_routes.select("id").build())).length;
}

/** The ledger's one row, with the facts the takeover story asserts on. */
async function ledgerRow(): Promise<{ state: string; result_id: string | null; attempt_id: string | null }> {
  const rows = await first.prisma.executor.query(
    first.prisma.builder.public.saved_route_idempotency.select("state", "result_id", "attempt_id").build(),
  );
  if (rows.length !== 1) throw new Error("expected one idempotency ledger row, found " + String(rows.length));
  const [row] = rows;
  if (row === undefined) throw new Error("expected one idempotency ledger row");
  return row;
}

/** A commit held until released: the seam that stalls one save between its
 * claim and its commit, so another save — or this test's assertions — can run
 * against the ledger as that claim stands. */
function heldCommit(seam: UsersSeam) {
  const claimed = signal();
  const released = signal();
  const realCommit = new NeonAtomicCommitStore(seam.prisma);
  const store: AtomicCommitStore = {
    insertRouteAndCommit: async (params) => {
      claimed.open();
      await released.opened;
      return realCommit.insertRouteAndCommit(params);
    },
  };
  return { store, claimed: claimed.opened, release: released.open };
}

async function stalledHolderLosesAfterCommittedTakeover(): Promise<void> {
  const holder = heldCommit(first);
  const holderSave = save(first, holder.store, NOW);
  const holderSettled = Promise.allSettled([holderSave]);
  try {
    await holder.claimed;
    // Past the liveness window the takeover reclaims the stale claim and commits.
    // The claim's INSERT stamped the holder's virtual NOW as its created_at, so
    // the row's age is exactly what the scenario states — no back-dating UPDATE
    // is needed (and none is possible: the guard freezes a tokened claim).
    const takeoverRoute = await save(second, new NeonAtomicCommitStore(second.prisma), TAKEOVER_AT);
    holder.release();
    await expect(holderSave).rejects.toMatchObject({ code: "IDEMPOTENCY_IN_FLIGHT", status: 409 });
    expect(await countRoutes()).toBe(1);
    const rows = await first.prisma.executor.query(first.prisma.builder.public.saved_routes.select("id").build());
    expect(rows.map((row) => row.id)).toEqual([takeoverRoute.id]);
    // The takeover's ledger row answers with the takeover's route, and its
    // attempt is spent — cleared by the commit, so nothing can match it again.
    expect(await ledgerRow()).toEqual({ state: "committed", result_id: takeoverRoute.id, attempt_id: null });
  } finally {
    holder.release();
    await holderSettled;
  }
}

async function stalledHolderLosesAgainstInFlightTakeover(): Promise<void> {
  const holder = heldCommit(first);
  const holderSave = save(first, holder.store, NOW);
  const holderSettled = Promise.allSettled([holderSave]);
  try {
    await holder.claimed;
    // The takeover starts only after the holder's initial INSERT has landed,
    // so the takeover cannot claim the key first and starve the holder.
    const takeover = heldCommit(second);
    const takeoverSave = save(second, takeover.store, TAKEOVER_AT);
    const takeoverSettled = Promise.allSettled([takeoverSave]);
    try {
      // The takeover reclaims the stale claim and is held before its own commit:
      // the ledger is the takeover's in-flight claim, and nothing has committed.
      await takeover.claimed;
      // The stalled holder wakes NOW and must be rejected on the attempt
      // comparison alone — no committed row exists to answer with.
      holder.release();
      await expect(holderSave).rejects.toMatchObject({ code: "IDEMPOTENCY_IN_FLIGHT", status: 409 });
      expect(await countRoutes()).toBe(0);
      const inFlight = await ledgerRow();
      expect(inFlight).toMatchObject({ state: "in_progress", result_id: null });
      expect(typeof inFlight.attempt_id).toBe("string");
      // Released, the takeover commits the one route this key will ever carry.
      takeover.release();
      const takeoverRoute = await takeoverSave;
      expect(await countRoutes()).toBe(1);
      expect(await ledgerRow()).toEqual({ state: "committed", result_id: takeoverRoute.id, attempt_id: null });
    } finally {
      takeover.release();
      await takeoverSettled;
    }
  } finally {
    holder.release();
    await holderSettled;
  }
}

databaseDescribe("the stalled holder's late commit rolls back after a takeover", () => {
  it("leaves exactly the takeover's one route and its committed ledger", async () => {
    await stalledHolderLosesAfterCommittedTakeover();
  });

  it("rejects the late commit against the takeover's still-in-flight claim", async () => {
    await stalledHolderLosesAgainstInFlightTakeover();
  });

  it("an uncontended claim commits normally", async () => {
    const route = await save(first, new NeonAtomicCommitStore(first.prisma), NOW);
    expect(await countRoutes()).toBe(1);
    const rows = await first.prisma.executor.query(first.prisma.builder.public.saved_routes.select("id").build());
    expect(rows.map((row) => row.id)).toEqual([route.id]);
  });
});
