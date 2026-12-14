import type { SavedRoute } from "@animichi/contract";
import { describe, expect, it } from "vitest";
import { canonicalFingerprint } from "../src/domain/saved-route-idempotency";
import {
  INPUT, KEY, NOW, OP, RETENTION_MS, ROUTE_ID,
  fakeUsersPrisma, flushMicrotasks, save, seed, singleLedger, stores,
} from "./fake-saved-route-support";

describe("A1: reclaim() must never be a tautology", () => {
  it("never reclaims a committed row that is still within its retention window", async () => {
    // A committed row 20s old (past the 10s in-flight window, but nowhere
    // near its 24h retention expiry) must be untouchable by reclaim(). The
    // staleness predicate rides the UPDATE's own WHERE, so it is evaluated
    // against the row AS IT STANDS; the tautological shape (comparing the
    // row's expiry to the caller's freshly computed new expiry) would
    // silently overwrite this row.
    const store = fakeUsersPrisma();
    const staleCreatedAt = NOW - 20_000;
    const committedResult = {
      id: ROUTE_ID, title: "Tokyo", point_ids: ["p1"], status: "saved" as const,
      saved_at: null, updated_at: new Date(staleCreatedAt).toISOString(),
    };
    seed(store, {
      state: "committed",
      result: committedResult, result_id: ROUTE_ID,
      created_at: new Date(staleCreatedAt).toISOString(),
      expires_at: new Date(staleCreatedAt + RETENTION_MS).toISOString(),
    });
    const { idemStore } = stores(store);
    const outcome = await idemStore.reclaim({
      ownerUserId: "user-a", op: OP, key: KEY,
      fingerprint: canonicalFingerprint(INPUT),
      expiresAt: new Date(NOW + RETENTION_MS).toISOString(), now: NOW,
    });
    expect(outcome).toMatchObject({ kind: "exists", row: { state: "committed" } });
    expect(singleLedger(store).state).toBe("committed");
    expect(singleLedger(store).result).toEqual(committedResult);
  });

  it("concurrent reclaims of the same stale in-progress row: exactly one wins", async () => {
    const store = fakeUsersPrisma();
    const staleCreatedAt = NOW - 20_000; // past the 10s in-flight window
    seed(store, {
      created_at: new Date(staleCreatedAt).toISOString(),
      expires_at: new Date(staleCreatedAt + RETENTION_MS).toISOString(), // not yet expired
    });
    const outcomes = await Promise.allSettled([
      save(store, "user-a", INPUT, KEY),
      save(store, "user-a", INPUT, KEY),
    ]);
    const fulfilled = outcomes.filter((o): o is PromiseFulfilledResult<SavedRoute> => o.status === "fulfilled");
    const rejected = outcomes.filter((o): o is PromiseRejectedResult => o.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({ code: "IDEMPOTENCY_IN_FLIGHT", status: 409, defined: true });
    expect(store.rows).toHaveLength(1);
    expect(singleLedger(store).state).toBe("committed");
    await flushMicrotasks();
  });
});

describe("AC2 atomicity: insert and ledger commit are indivisible", () => {
  it("inserts the route row exactly once for a fresh key and never on a replay", async () => {
    const store = fakeUsersPrisma();
    await save(store, "user-a", INPUT, KEY);
    const inserts = () => store.queries.filter((q) => q.kind === "insert" && q.table === "saved_routes").length;
    expect(inserts()).toBe(1);
    expect(store.queries.filter((q) => q.kind === "update" && q.table === "saved_route_idempotency")).toHaveLength(1);
    await save(store, "user-a", INPUT, KEY);
    expect(inserts()).toBe(1);
  });

  it("a failed ledger commit takes the route row back with it", async () => {
    // The ledger commit is the second statement of the pair. Without the
    // transaction the route row would survive it, leaving an orphan the
    // ledger never committed to.
    const store = fakeUsersPrisma([], {
      beforePlan: (index, queries) => {
        const statement = queries[index];
        if (statement?.kind === "update" && statement.table === "saved_route_idempotency") {
          throw new Error("ledger commit unavailable");
        }
      },
    });
    await expect(save(store, "user-a", INPUT, KEY)).rejects.toThrow("ledger commit unavailable");
    expect(store.rows).toHaveLength(0);
    expect([...store.idemRows.values()].some((row) => row.state === "committed")).toBe(false);
  });

  it("a rolled-back orphan (no route behind in_progress) is reclaimed into ONE route", async () => {
    // Atomic rollback leaves an in_progress ledger with NO route; the old
    // split-by-request flow would instead leave a committed route row that a
    // later reclaim re-inserted into a DUPLICATE.
    const store = fakeUsersPrisma();
    seed(store);
    await expect(save(store, "user-a", INPUT, KEY))
      .rejects.toMatchObject({ code: "IDEMPOTENCY_IN_FLIGHT", status: 409, defined: true });
    expect(store.rows).toHaveLength(0);
    const retry = await save(store, "user-a", INPUT, KEY, { now: () => NOW + RETENTION_MS + 1 });
    expect(retry).toBeTruthy();
    expect(store.rows).toHaveLength(1);
    expect(singleLedger(store).state).toBe("committed");
  });
});
