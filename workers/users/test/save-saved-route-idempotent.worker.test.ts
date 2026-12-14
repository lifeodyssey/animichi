import { describe, expect, it } from "vitest";
import { canonicalFingerprint } from "../src/domain/saved-route-idempotency";
import {
  INPUT, KEY, NOW, OP, RETENTION_MS, ROUTE_ID,
  fakeUsersPrisma, flushMicrotasks, save, seed, singleLedger,
} from "./fake-saved-route-support";

describe("AC2: idempotent create atomically records key/fingerprint/state/result", () => {
  it("stores the claim, the committed state and the SavedRoute result under the key", async () => {
    const store = fakeUsersPrisma();
    const route = await save(store, "user-a", INPUT, KEY);
    expect(store.rows).toHaveLength(1);
    expect(singleLedger(store)).toMatchObject({
      owner_user_id: "user-a", op: OP, key: KEY,
      fingerprint: canonicalFingerprint(INPUT), state: "committed",
    });
    expect(singleLedger(store).result).toEqual(route);
  });
});

describe("AC3: same key semantics", () => {
  it("replays the original result for the same key/payload", async () => {
    const store = fakeUsersPrisma();
    const first = await save(store, "user-a", INPUT, KEY);
    const second = await save(store, "user-a", INPUT, KEY);
    expect(second).toEqual(first);
    expect(store.rows).toHaveLength(1);
  });

  it("returns a typed 409 for the same key with a different payload", async () => {
    const store = fakeUsersPrisma();
    seed(store, {
      state: "committed",
      fingerprint: canonicalFingerprint({ title: "Tokyo", point_ids: ["p1"], status: "saved" }),
      result: { id: ROUTE_ID, title: "Tokyo", point_ids: ["p1"], status: "saved", saved_at: null, updated_at: new Date(NOW).toISOString() },
      result_id: ROUTE_ID,
    });
    let thrown: unknown;
    try {
      await save(store, "user-a", { title: "Osaka", point_ids: ["p9"], status: "saved" }, KEY);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: "IDEMPOTENCY_CONFLICT", status: 409, defined: true });
    expect(store.rows).toHaveLength(0);
    await flushMicrotasks();
  });

  it("concurrent duplicates create exactly one row", async () => {
    const store = fakeUsersPrisma();
    const outcomes = await Promise.all([
      save(store, "user-a", INPUT, KEY),
      save(store, "user-a", INPUT, KEY),
    ]);
    expect(outcomes[0]).toEqual(outcomes[1]);
    expect(store.rows).toHaveLength(1);
    expect(singleLedger(store).state).toBe("committed");
  });
});

describe("AC4: deterministic retry semantics", () => {
  it("a retry after a committed-but-lost response replays the original result (timeout-after-commit)", async () => {
    const store = fakeUsersPrisma();
    const first = await save(store, "user-a", INPUT, KEY);
    // The first response was lost; the retry (later, across isolates) must
    // return the SAME route without a second saved row.
    const retry = await save(store, "user-a", INPUT, KEY, { now: () => NOW + 5_000 });
    expect(retry).toEqual(first);
    expect(store.rows).toHaveLength(1);
  });

  it("two users sharing a key string each create their own route (owner scope)", async () => {
    const store = fakeUsersPrisma();
    await save(store, "user-a", INPUT, KEY);
    await save(store, "user-b", INPUT, KEY);
    expect(store.rows).toHaveLength(2);
    expect(store.idemRows.size).toBe(2);
    expect(store.rows.map((row) => row.user_id).sort()).toEqual(["user-a", "user-b"]);
  });

  it("an expired key is reclaimed: a retry creates a fresh route and refreshes the ledger", async () => {
    const store = fakeUsersPrisma();
    const first = await save(store, "user-a", INPUT, KEY);
    // Past retention: the old committed key no longer shields the operation.
    await save(store, "user-a", INPUT, KEY, { now: () => NOW + RETENTION_MS + 1 });
    expect(store.rows).toHaveLength(2);
    expect(singleLedger(store).result).not.toEqual(first);
    expect(singleLedger(store).state).toBe("committed");
  });

  it("a committed row outlives a mid-retry identity change in created_at (cross-isolate)", async () => {
    const store = fakeUsersPrisma();
    const first = await save(store, "user-a", INPUT, KEY);
    // A later isolate arriving inside the liveness window still replays.
    const second = await save(store, "user-a", INPUT, KEY, { now: () => NOW + 1_000 });
    expect(second).toEqual(first);
    expect(store.rows).toHaveLength(1);
  });

  it("an in-flight conflict surfaces a typed retryable 409 once the budget is exhausted", async () => {
    // A row in_progress that never commits: the bounded re-read gives up with
    // a typed, retryable 409 rather than creating a duplicate row.
    const store = fakeUsersPrisma();
    seed(store);
    await expect(save(store, "user-a", INPUT, KEY))
      .rejects.toMatchObject({ code: "IDEMPOTENCY_IN_FLIGHT", status: 409, defined: true });
    expect(store.rows).toHaveLength(0);
  });
});
