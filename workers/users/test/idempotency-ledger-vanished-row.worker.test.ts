/**
 * The arms that fire when the ledger row is gone by the time the claim's
 * follow-up read runs.
 *
 * Nothing in this service deletes ledger rows, so both stories are races with a
 * concurrent writer rather than request shapes: `reclaim` declines to overwrite a
 * live row and then reads one that has since been deleted, and `claim` loses its
 * INSERT to a conflicting row that is gone before it can be read back. The
 * adapter's answer in both cases is the same — this caller holds the claim — and
 * what differs is the row it writes to get there.
 *
 * The anomaly that never stops is the last describe: every INSERT conflicts and
 * every read finds nothing, forever. The re-claim cannot spin, so it is bounded
 * (`MAX_CLAIM_CONFLICT_RETRIES`) and exhaustion is the retryable in-flight
 * error; an opponent that refills the key under its own attempt ends the race
 * the other way — the caller reports the row it lost to, and the opponent's
 * claim is never taken over.
 *
 * `beforePlan` is the fake's documented seam for staging a race between two
 * statements of one flow; index 1 is the read that follows the write in both.
 */
import type { SaveSavedRouteInput } from "@animichi/contract";
import { describe, expect, it } from "vitest";
import { NeonAtomicCommitStore } from "../src/adapters/neon-atomic-commit";
import { MAX_CLAIM_CONFLICT_RETRIES, NeonIdempotencyStore } from "../src/adapters/neon-idempotency-store";
import { saveSavedRouteIdempotent } from "../src/application/save-saved-route-idempotent";
import { IDEMPOTENCY_RETENTION_MS, canonicalFingerprint } from "../src/domain/saved-route-idempotency";
import { fakeUsersPrisma, ledgerKey, type FakeLedgerRow, type FakeUsersPrisma } from "./fake-users-prisma";

const OP = "saveSavedRoute";
const KEY = "key-001";
const NOW = 1_752_933_600_000; // 2026-07-13T04:00:00.000Z
const LATER = NOW + 5_000;
const EXPIRES_AT = new Date(NOW + IDEMPOTENCY_RETENTION_MS).toISOString();
const INPUT: SaveSavedRouteInput = { title: "Tokyo", point_ids: ["p1"], status: "saved" };
const FINGERPRINT = canonicalFingerprint(INPUT);
const ROUTE_ID = "00000000-0000-4000-8000-000000000001";
/** A committed route the ledger can replay, as its snapshot holds it. */
const ROUTE = {
  id: ROUTE_ID, title: "Tokyo", point_ids: ["p1"], status: "saved" as const,
  saved_at: null, updated_at: new Date(NOW).toISOString(),
};
/** One ledger row, with only the facts a test cares about spelled out. */
function ledgerRow(overrides: Partial<FakeLedgerRow> = {}): FakeLedgerRow {
  return {
    owner_user_id: "user-a", op: OP, key: KEY, fingerprint: FINGERPRINT,
    state: "in_progress", result: null, result_id: null,
    created_at: new Date(NOW).toISOString(), expires_at: EXPIRES_AT, attempt_id: null,
    ...overrides,
  };
}

/** A committed, in-retention ledger row; the fake deletes it before the read. */
function storeLosingTheRow(): FakeUsersPrisma {
  const hooks: (() => void)[] = [
    () => undefined,
    () => { store.idemRows.clear(); },
  ];
  const store = fakeUsersPrisma([], { beforePlan: (index) => hooks[index]?.() });
  const row = ledgerRow({ state: "committed", result: ROUTE, result_id: ROUTE_ID });
  store.idemRows.set(ledgerKey(row.owner_user_id, row.op, row.key), row);
  return store;
}

/** The raw `pg` failure a colliding INSERT reads off the driver: the SQLSTATE
 * spelled `code`-style, beside the table it names. */
function uniqueViolationOnLedger(): Error {
  return Object.assign(new Error('duplicate key value violates unique constraint on "saved_route_idempotency"'), {
    code: "23505",
    table: "saved_route_idempotency",
  });
}

/** Narrow a claim/reclaim outcome to the fresh claim these tests drive at; the
 * exists arm is a fixture bug here, so the assert names the branch it refuses. */
type ClaimOutcome = Awaited<ReturnType<NeonIdempotencyStore["reclaim"]>>;

function assertClaimed(
  outcome: ClaimOutcome,
): asserts outcome is { kind: "claimed"; attemptId: string } {
  expect(outcome.kind).toBe("claimed");
  const attemptId = (outcome as { attemptId?: unknown }).attemptId;
  expect(typeof attemptId).toBe("string");
  expect(attemptId).not.toBe("");
}

/** An explicit ordered action table for statement index `index`. */
function orderedHooks(...hooks: (() => void)[]): (index: number) => void {
  return (index) => hooks[index]?.();
}

describe("a ledger row that vanishes between two statements of one claim", () => {
  it("re-claims a row deleted after the reclaim predicate refused to touch it", async () => {
    const store = storeLosingTheRow();
    const outcome = await new NeonIdempotencyStore(store.prisma).reclaim({
      ownerUserId: "user-a", op: OP, key: KEY, fingerprint: FINGERPRINT, expiresAt: EXPIRES_AT, now: LATER,
    });
    assertClaimed(outcome);
    expect(outcome.attemptId).toMatch(/^[0-9a-f-]{36}$/);
    // The claim the caller now holds is the one the fallback wrote, stamped with
    // the reclaimer's own clock rather than the deleted row's facts — and the
    // row persists THIS claim's attempt, so the commit's compare-and-commit
    // can match it.
    expect([...store.idemRows.values()]).toEqual([
      ledgerRow({ created_at: new Date(LATER).toISOString(), attempt_id: outcome.attemptId }),
    ]);
  });

  it("lets the caller create when its conflicting row is gone before the read", async () => {
    const store = storeLosingTheRow();
    const route = await saveSavedRouteIdempotent(
      new NeonAtomicCommitStore(store.prisma), new NeonIdempotencyStore(store.prisma),
      "user-a", INPUT, KEY, { now: () => NOW },
    );
    expect(route).toMatchObject({ title: "Tokyo", status: "saved", point_ids: ["p1"] });
    expect(store.rows).toHaveLength(1);
  });

  it("reads a key no row carries as undefined", async () => {
    const store = fakeUsersPrisma();
    const row = await new NeonIdempotencyStore(store.prisma).read({ ownerUserId: "user-a", op: OP, key: KEY });
    expect(row).toBeUndefined();
  });
});

describe("a conflicting row that never settles", () => {
  it("reports the retryable in-flight error once its retries are exhausted", async () => {
    // Every INSERT conflicts and every follow-up read finds nothing: the
    // anomaly that would otherwise spin the promise "claimed" forever. Indexes
    // alternate INSERT (even) / read (odd) across the whole retry loop.
    const conflict = (): void => { throw uniqueViolationOnLedger(); };
    const read = (): void => undefined;
    const hooks = Array.from(
      { length: MAX_CLAIM_CONFLICT_RETRIES },
      () => [conflict, read],
    ).flat();
    const store = fakeUsersPrisma([], { beforePlan: orderedHooks(...hooks) });
    await expect(new NeonIdempotencyStore(store.prisma).claim({
      ownerUserId: "user-a", op: OP, key: KEY, fingerprint: FINGERPRINT, expiresAt: EXPIRES_AT, now: NOW,
    })).rejects.toMatchObject({ code: "IDEMPOTENCY_IN_FLIGHT" });
    // Bounded, not spun: one INSERT and one read per round, MAX rounds.
    expect(store.queries).toHaveLength(MAX_CLAIM_CONFLICT_RETRIES * 2);
  });

  it("settles on the opponent's refilled row instead of re-claiming over it", async () => {
    const opponentAttempt = "00000000-0000-4000-8000-000000000002";
    const opponent = ledgerRow({ state: "in_progress", attempt_id: opponentAttempt });
    const store = fakeUsersPrisma([], {
      beforePlan: orderedHooks(
        // Round 1: the INSERT conflicts with a row the read then finds gone.
        () => { throw uniqueViolationOnLedger(); },
        () => undefined,
        // Round 2: the opponent has refilled the key under its own attempt,
        // so the re-INSERT conflicts again and the read settles on its row.
        () => {
          store.idemRows.set(ledgerKey(opponent.owner_user_id, opponent.op, opponent.key), opponent);
          throw uniqueViolationOnLedger();
        },
        () => undefined,
      ),
    });
    const outcome = await new NeonIdempotencyStore(store.prisma).claim({
      ownerUserId: "user-a", op: OP, key: KEY, fingerprint: FINGERPRINT, expiresAt: EXPIRES_AT, now: NOW,
    });
    // The refill ends the anomaly: this caller reports the row it lost to,
    // and the opponent's attempt survives untouched — no re-claim over it.
    expect(outcome).toMatchObject({ kind: "exists", row: { state: "in_progress" } });
    expect(store.idemRows.get(ledgerKey("user-a", OP, KEY))?.attempt_id).toBe(opponentAttempt);
    expect(store.queries).toHaveLength(4);
  });
});
