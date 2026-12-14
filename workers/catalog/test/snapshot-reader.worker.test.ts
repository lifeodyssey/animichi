/**
 * Snapshot reader API tests (issue #1012, AC5 - api).
 *
 * The public reader surface (readCurrentSnapshot / rollbackToPrevious) returns
 * only a complete current manifest and supports a deliberate rollback to the
 * previous snapshot, never exposing partial data. Driven through fakes in the
 * worker pool so the reader contract is deterministic and runnable locally.
 */
import { describe, expect, it } from "vitest";
import { publishSnapshot } from "../src/publish/snapshot";
import { readCurrentSnapshot, rollbackToPrevious } from "../src/publish/snapshot";
import { fakeTableRows } from "./fakes/fake-catalog-prisma";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";

async function storeWithTwoSnapshots() {
  const { store } = inMemoryObjectStore();
  const query = fakeTableRows({ bangumi: [{ id: "w1", title: "Lucky Star" }] });
  const first = await publishSnapshot({ query, store }, { sourceRunId: "daily-1", createdAt: "2026-08-14T00:00:00Z" });
  const second = await publishSnapshot({ query, store }, { sourceRunId: "daily-2", createdAt: "2026-08-15T00:00:00Z" });
  if (first.status !== "published" || second.status !== "published") throw new Error("test fixture publish did not activate");
  return { store, query, firstId: first.snapshot.snapshotId, secondId: second.snapshot.snapshotId };
}

describe("readCurrentSnapshot (AC5)", () => {
  it("returns null before any snapshot publishes", async () => {
    const { store } = inMemoryObjectStore();
    expect(await readCurrentSnapshot({ query: fakeTableRows({}), store })).toBeNull();
  });

  it("observes only the complete current snapshot, never partial data", async () => {
    const { store, query, secondId } = await storeWithTwoSnapshots();
    const current = await readCurrentSnapshot({ query, store });
    expect(current?.snapshotId).toBe(secondId);
    expect(current?.sourceRunId).toBe("daily-2");
    expect(current?.objects.length).toBe(6);
    expect(current?.objects.every((object) => /^[0-9a-f]{64}$/.test(object.hash))).toBe(true);
  });

  it("rolls back to the previous snapshot and swaps the retained pair", async () => {
    const { store, query, firstId } = await storeWithTwoSnapshots();
    const rolledBack = await rollbackToPrevious({ query, store });
    expect(rolledBack?.snapshotId).toBe(firstId);
    const nowCurrent = await readCurrentSnapshot({ query, store });
    expect(nowCurrent?.snapshotId).toBe(firstId);
    const again = await readCurrentSnapshot({ query, store });
    expect(again?.snapshotId).toBe(firstId);
  });
});
