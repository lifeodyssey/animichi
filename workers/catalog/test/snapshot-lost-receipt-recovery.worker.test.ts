/**
 * Lost pointer-write receipt recovery (issue #1012).
 *
 * A pointer compare-and-set that throws may still have landed. The attempt must
 * never blindly delete a candidate that could already be live: when the pointer
 * reads back this attempt's version it reports published; when even the
 * recovery read fails it leaves every key for GC's fence and grace window.
 */
import { describe, expect, it } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import type { ObjectStore } from "../src/publish/object-store";
import { publishSnapshot, readManifest, type PublishResult } from "../src/publish/snapshot";
import { readPointer, POINTER_KEY } from "../src/publish/pointer";
import { fakeTableRows } from "./fakes/fake-catalog-prisma";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";

/** Mutable fault counter a wrapper bumps when the injected fault fires. */
interface Fired { count: number }
const newFired = (): Fired => ({ count: 0 });

/** Wrap the pointer flip so it WRITES, then loses its receipt. */
function receiptLost(store: ObjectStore, fired: Fired): ObjectStore {
  const lost = <T>(write: () => Promise<T>) => async (): Promise<T> => {
    fired.count += 1;
    await write();
    throw new Error("injected receipt loss");
  };
  return {
    ...store,
    put: (key, entry) => (key === POINTER_KEY ? lost(() => store.put(key, entry))() : store.put(key, entry)),
    putIfMatch: (key, entry, etag) => (key === POINTER_KEY ? lost(() => store.putIfMatch(key, entry, etag))() : store.putIfMatch(key, entry, etag)),
  };
}

/** Wrap the pointer flip so it WRITES, then loses its receipt; every pointer read after that rejects (recovery unreadable). */
function receiptLostThenUnreadable(store: ObjectStore, fired: Fired): ObjectStore {
  return {
    ...store,
    get: (key) => (key === POINTER_KEY && fired.count > 0
      ? Promise.reject(new Error("injected recovery read fault")) : store.get(key)),
    getWithEtag: (key) => (key === POINTER_KEY && fired.count > 0
      ? Promise.reject(new Error("injected recovery read fault")) : store.getWithEtag(key)),
    putIfMatch: async (key, entry, etag) => {
      if (key !== POINTER_KEY) return store.putIfMatch(key, entry, etag);
      const landed = await store.putIfMatch(key, entry, etag);
      fired.count += 1;
      throw new Error(`injected receipt loss (landed=${String(landed)})`);
    },
  };
}

/** Assert a published outcome and return it. */
function publishedResult(result: PublishResult): Extract<PublishResult, { status: "published" }> {
  if (result.status !== "published") throw new Error(`expected published, got ${result.status}`);
  return result;
}

/** Publish the pre-fix live snapshot A and return its snapshot id. */
async function seed(store: ObjectStore): Promise<string> {
  const query: CatalogPrisma = fakeTableRows({ bangumi: [{ id: "w1", title: "Lucky Star" }] });
  const first = await publishSnapshot({ query, store }, { sourceRunId: "daily-1", createdAt: "2026-08-14T00:00:00Z" });
  return publishedResult(first).snapshot.snapshotId;
}

describe("publishSnapshot pointer-write receipt recovery (real hazard)", () => {
  it("reports published when the pointer write landed but its receipt was lost", async () => {
    const { store, keys } = inMemoryObjectStore();
    const liveId = await seed(store);
    const fired = newFired();
    const result = publishedResult(await publishSnapshot(
      { query: fakeTableRows({ bangumi: [{ id: "w2" }] }), store: receiptLost(store, fired) },
      { sourceRunId: "daily-2", createdAt: "2026-08-15T00:00:00Z" },
    ));
    expect(fired.count).toBe(1);
    expect((await readPointer(store)).current).toBe(result.snapshot.snapshotId);
    expect((await readPointer(store)).previous).toBe(liveId);
    const manifest = await readManifest(store, result.snapshot.snapshotId);
    expect(manifest?.objects.length).toBe(6);
    const objects = await Promise.all((manifest?.objects ?? []).map((object) => store.get(object.key)));
    objects.forEach((entry, index) => { expect(entry, manifest?.objects[index]?.key).not.toBeNull(); });
    expect(keys()).toContain(`snapshots/${result.snapshot.snapshotId}/manifest.json`);
  });

  it("keeps every candidate key when the pointer write landed but its receipt AND the recovery read are lost", async () => {
    const { store, keys } = inMemoryObjectStore();
    const liveId = await seed(store);
    const fired = newFired();
    const result = await publishSnapshot(
      { query: fakeTableRows({ bangumi: [{ id: "w2" }] }), store: receiptLostThenUnreadable(store, fired) },
      { sourceRunId: "daily-2", createdAt: "2026-08-15T00:00:00Z" },
    );
    // Exactly one real conditional pointer write ran, and its receipt was lost.
    expect(fired.count).toBe(1);
    expect(result.status).toBe("stagingFailed");
    // The landed write is observable to every later reader: the candidate IS current, with all 7 keys.
    const landed = await readPointer(store);
    expect(landed.previous).toBe(liveId);
    expect(landed.current).not.toBeNull();
    expect(keys().filter((key) => key.startsWith(`snapshots/${String(landed.current)}/`)).length).toBe(7);
  });
});
