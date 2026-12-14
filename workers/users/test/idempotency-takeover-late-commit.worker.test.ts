import type { SavedRoute, SaveSavedRouteInput } from "@animichi/contract";
import { describe, expect, it } from "vitest";
import { NeonAtomicCommitStore } from "../src/adapters/neon-atomic-commit";
import { NeonIdempotencyStore } from "../src/adapters/neon-idempotency-store";
import { saveSavedRouteIdempotent, type AtomicCommitStore } from "../src/application/save-saved-route-idempotent";
import { fakeUsersPrisma, type FakeUsersPrisma } from "./fake-users-prisma";
import { instantPause } from "./instant-pause";

/**
 * The takeover race: a stalled claim holder loses its key to a takeover once
 * the 10 s liveness window lapses, and the takeover commits. The stalled holder
 * then wakes and reaches its own atomic commit. Compare-and-commit on the
 * attempt the claim issued is what rolls that late transaction back — without
 * it the holder's INSERT lands a SECOND route behind the takeover's committed
 * ledger row.
 *
 * The holder's commit is staged through the same signal/release seam the
 * concurrent-save integration suite uses: the holder claims, is held at the
 * start of its transaction, the takeover runs to completion, and only then is
 * the holder released to attempt its late commit.
 *
 * The middle test is the timing that makes the compare half observable on its
 * own: the takeover is held BEFORE its commit, so when the stalled holder wakes
 * the ledger row is still the takeover's in-flight claim. Rolling the holder
 * back there — before any committed row exists to hide behind — is exactly the
 * compare-and-commit the integration suite cannot stage below the ledger's
 * committed state.
 */
const NOW = Date.parse("2026-07-13T04:00:00.000Z");
const KEY = "key-001";
const INPUT: SaveSavedRouteInput = { title: "Tokyo", point_ids: ["p1", "p2"], status: "saved" };
/** One tick past the 10 s liveness window (IDEMPOTENCY_EXECUTION_TIMEOUT_MS). */
const TAKEOVER_AT = NOW + 11_000;
/** Still inside the liveness window: a takeover must NOT happen. */
const WITHIN_WINDOW = NOW + 5_000;

/** A one-shot signal: opened once, awaited anywhere. */
function signal() {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

/** The holder's commit store: signals once the claim is held and the commit is
 * about to start, then runs the real commit only on release. */
function heldCommit(commit: AtomicCommitStore["insertRouteAndCommit"]) {
  const claimed = signal();
  const released = signal();
  const store: AtomicCommitStore = {
    insertRouteAndCommit: async (params) => {
      claimed.open();
      await released.opened;
      return commit(params);
    },
  };
  return { store, claimed: claimed.opened, release: released.open };
}

function save(
  store: FakeUsersPrisma,
  atomicStore: AtomicCommitStore,
  now: number,
): Promise<SavedRoute> {
  return saveSavedRouteIdempotent(
    atomicStore, new NeonIdempotencyStore(store.prisma), "user-a", INPUT, KEY,
    { now: () => now, sleep: instantPause },
  );
}

function singleLedger(store: FakeUsersPrisma) {
  const row = [...store.idemRows.values()][0];
  if (row === undefined) throw new Error("expected one idempotency ledger row");
  return row;
}

/** The headline timing: the takeover commits, then the stalled holder's late
 * commit must roll back with no second route behind the winner. */
async function lateCommitRollsBackBehindTheCommittedTakeover(): Promise<void> {
    const store = fakeUsersPrisma();
    const realCommit = new NeonAtomicCommitStore(store.prisma);
    const held = heldCommit((params) => realCommit.insertRouteAndCommit(params));
    const holderSave = save(store, held.store, NOW);
    const holderSettled = Promise.allSettled([holderSave]);
    await held.claimed;
    // The takeover arrives past the liveness window, reclaims the stale row
    // and commits its own route.
    const takeoverRoute = await save(store, new NeonAtomicCommitStore(store.prisma), TAKEOVER_AT);
    held.release();
    // The stalled holder's late commit must NOT land: it answers the retryable
    // in-flight error, so its caller may retry and replay the committed result.
    await expect(holderSave).rejects.toMatchObject({ code: "IDEMPOTENCY_IN_FLIGHT", status: 409, defined: true });
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]?.id).toBe(takeoverRoute.id);
    expect(singleLedger(store).state).toBe("committed");
    expect(singleLedger(store).result_id).toBe(takeoverRoute.id);
    await holderSettled;
}

/** The compare half on its own: the takeover is still mid-commit when the
 * holder wakes, so the rejection must come from the attempt comparison. */
async function lateCommitRollsBackAgainstTheMidFlightTakeover(): Promise<void> {
    const store = fakeUsersPrisma();
    const realCommit = new NeonAtomicCommitStore(store.prisma);
    const heldA = heldCommit((params) => realCommit.insertRouteAndCommit(params));
    const holderSave = save(store, heldA.store, NOW);
    await heldA.claimed;
    // The takeover reclaims the stale row and is held before its own commit,
    // so the ledger is its in-flight claim and nothing has committed yet.
    const heldB = heldCommit((params) => realCommit.insertRouteAndCommit(params));
    const takeoverSave = save(store, heldB.store, TAKEOVER_AT);
    await heldB.claimed;
    // The stalled holder wakes NOW: its late commit must roll back against the
    // takeover's still-in-flight claim — no route from the holder, and the
    // takeover's claim stands exactly as it left it.
    heldA.release();
    await expect(holderSave).rejects.toMatchObject({ code: "IDEMPOTENCY_IN_FLIGHT", status: 409, defined: true });
    expect(store.rows).toHaveLength(0);
    const claim = singleLedger(store);
    expect(claim.state).toBe("in_progress");
    expect(claim.result).toBeNull();
    expect(claim.result_id).toBeNull();
    expect(claim.attempt_id).not.toBeNull();
    // Released, the takeover commits the one route this key will ever carry.
    heldB.release();
    const takeoverRoute = await takeoverSave;
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]?.id).toBe(takeoverRoute.id);
    expect(singleLedger(store).state).toBe("committed");
    expect(singleLedger(store).result_id).toBe(takeoverRoute.id);
}

describe("a takeover's commit wins; the stalled holder's late commit must roll back", () => {
  it("rolls back the late commit: no second route, the takeover's ledger result survives", async () => {
    await lateCommitRollsBackBehindTheCommittedTakeover();
  });
  it("rolls the late commit back even while the takeover's own commit is still in flight", async () => {
    await lateCommitRollsBackAgainstTheMidFlightTakeover();
  });

  it("an uncontended claim commits normally", async () => {
    const store = fakeUsersPrisma();
    const route = await save(store, new NeonAtomicCommitStore(store.prisma), NOW);
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]?.id).toBe(route.id);
    expect(singleLedger(store).state).toBe("committed");
  });

  it("a duplicate inside the liveness window is never a takeover: the holder still commits", async () => {
    const store = fakeUsersPrisma();
    const realCommit = new NeonAtomicCommitStore(store.prisma);
    const held = heldCommit((params) => realCommit.insertRouteAndCommit(params));
    const holderSave = save(store, held.store, NOW);
    await held.claimed;
    // Inside the window the duplicate cannot reclaim: it waits its bound out
    // and answers the retryable in-flight error without touching the ledger.
    await expect(save(store, new NeonAtomicCommitStore(store.prisma), WITHIN_WINDOW))
      .rejects.toMatchObject({ code: "IDEMPOTENCY_IN_FLIGHT", status: 409 });
    held.release();
    const holderRoute = await holderSave;
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]?.id).toBe(holderRoute.id);
    expect(singleLedger(store).state).toBe("committed");
  });
});
