/**
 * Failed-activation pre-write cleanup regressions (issue #1012).
 *
 * A staging failure or a pointer read/CAS failure BEFORE any pointer write
 * sweeps exactly this attempt's nonce keys; CAS exhaustion never corrupts the
 * live pointer. Lost pointer-write receipt recovery lives in
 * snapshot-lost-receipt-recovery.worker.test.ts. Faults are injected by exact
 * key and each case asserts the fault actually fired — no sleeps, no broad rejects.
 */
import { describe, expect, it } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import type { ObjectStore } from "../src/publish/object-store";
import { publishSnapshot, MAX_POINTER_CAS_ATTEMPTS, readManifest } from "../src/publish/snapshot";
import { readPointer, POINTER_KEY } from "../src/publish/pointer";
import { fakeTableRows } from "./fakes/fake-catalog-prisma";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";

/** Mutable fault counter a wrapper bumps when the injected fault fires. */
interface Fired { count: number }
const newFired = (): Fired => ({ count: 0 });

/** Wrap put so matching keys reject instead of writing (staging-failure injection). */
function putFault(store: ObjectStore, matches: (key: string) => boolean, fired: Fired): ObjectStore {
  return {
    ...store,
    put: (key, entry) => (matches(key) ? (fired.count += 1, Promise.reject(new Error(`injected put fault: ${key}`))) : store.put(key, entry)),
  };
}

/** Wrap getWithEtag so the pointer CAS read rejects while the plain recovery read still works. */
function getWithEtagFault(store: ObjectStore, fired: Fired): ObjectStore {
  return {
    ...store,
    getWithEtag: (key) => (key === POINTER_KEY ? (fired.count += 1, Promise.reject(new Error("injected pointer read fault"))) : store.getWithEtag(key)),
  };
}

/** Wrap the pointer reads (get AND getWithEtag) so every read from the blockedFrom-th on rejects until released. */
function pointerReadsBlocked(store: ObjectStore, fired: Fired, blockedFrom: number): { store: ObjectStore; release: () => void } {
  let reads = 0;
  let blockAt = blockedFrom;
  const gate = <T>(op: () => Promise<T>): Promise<T> => {
    reads += 1;
    return reads >= blockAt ? (fired.count += 1, Promise.reject(new Error("injected pointer read fault"))) : op();
  };
  const wrapped: ObjectStore = {
    ...store,
    get: (key) => (key === POINTER_KEY ? gate(() => store.get(key)) : store.get(key)),
    getWithEtag: (key) => (key === POINTER_KEY ? gate(() => store.getWithEtag(key)) : store.getWithEtag(key)),
  };
  return { store: wrapped, release: () => { blockAt = Number.MAX_SAFE_INTEGER; } };
}

/** Wrap putIfMatch so every pointer flip reports a lost CAS race without writing. */
function casLosing(store: ObjectStore, fired: Fired): ObjectStore {
  return {
    ...store,
    putIfMatch: (key, entry, etag) => (key === POINTER_KEY ? (fired.count += 1, Promise.resolve(false)) : store.putIfMatch(key, entry, etag)),
  };
}

/** Publish the pre-fix live snapshot A and return its object prefix. */
const seed = async (store: ObjectStore): Promise<string> => {
  const query: CatalogPrisma = fakeTableRows({ bangumi: [{ id: "w1", title: "Lucky Star" }] });
  const first = await publishSnapshot({ query, store }, { sourceRunId: "daily-1", createdAt: "2026-08-14T00:00:00Z" });
  if (first.status !== "published") throw new Error("test fixture publish did not activate");
  return `snapshots/${first.snapshot.snapshotId}/`;
};

describe("publishSnapshot staging-failure cleanup (Astra r1 hazards)", () => {
  it("sweeps this attempt's keys when a data-object put fails", async () => {
    const { store, keys } = inMemoryObjectStore();
    const livePrefix = await seed(store);
    const fired = newFired();
    const result = await publishSnapshot(
      { query: fakeTableRows({ bangumi: [{ id: "w2" }] }), store: putFault(store, (key) => key.endsWith("/data/works.json"), fired) },
      { sourceRunId: "daily-2", createdAt: "2026-08-15T00:00:00Z" },
    );
    expect(fired.count).toBe(1);
    expect(result.status).toBe("stagingFailed");
    expect(keys().filter((key) => key !== POINTER_KEY && !key.startsWith(livePrefix))).toEqual([]);
    expect(await readManifest(store, livePrefix.slice("snapshots/".length, -1))).not.toBeNull();
  });

  it("sweeps this attempt's keys when the manifest put fails", async () => {
    const { store, keys } = inMemoryObjectStore();
    const livePrefix = await seed(store);
    const fired = newFired();
    const result = await publishSnapshot(
      { query: fakeTableRows({ bangumi: [{ id: "w2" }] }), store: putFault(store, (key) => key.endsWith("/manifest.json"), fired) },
      { sourceRunId: "daily-2", createdAt: "2026-08-15T00:00:00Z" },
    );
    expect(fired.count).toBe(1);
    expect(result.status).toBe("stagingFailed");
    expect(keys().filter((key) => key !== POINTER_KEY && !key.startsWith(livePrefix))).toEqual([]);
  });
});

describe("publishSnapshot pointer-read outcome resolution (Astra r1 hazards)", () => {
  it("sweeps the candidate when the pointer CAS read fails after staging and before any write", async () => {
    const { store, keys } = inMemoryObjectStore();
    const livePrefix = await seed(store);
    const fired = newFired();
    const result = await publishSnapshot(
      { query: fakeTableRows({ bangumi: [{ id: "w2" }] }), store: getWithEtagFault(store, fired) },
      { sourceRunId: "daily-2", createdAt: "2026-08-15T00:00:00Z" },
    );
    expect(fired.count).toBe(1);
    expect(result.status).toBe("stagingFailed");
    expect(keys().filter((key) => key !== POINTER_KEY && !key.startsWith(livePrefix))).toEqual([]);
    expect((await readPointer(store)).current).toBe(livePrefix.slice("snapshots/".length, -1));
  });

});

describe("publishSnapshot pointer-flip outcome recovery (Astra r1 hazards)", () => {

  it("sweeps the candidate when the third pointer read fails before any pointer write", async () => {
    const { store, keys } = inMemoryObjectStore();
    const liveId = (await seed(store)).slice("snapshots/".length, -1);
    const fired = newFired();
    const reads = pointerReadsBlocked(store, fired, 3);
    const result = await publishSnapshot(
      { query: fakeTableRows({ bangumi: [{ id: "w2" }] }), store: reads.store },
      { sourceRunId: "daily-2", createdAt: "2026-08-15T00:00:00Z" },
    );
    // Only the CAS read fired: the failure is pre-write, so the attempt sweeps instead of re-reading.
    expect(fired.count).toBe(1);
    expect(result.status).toBe("stagingFailed");
    expect(keys().filter((key) => key !== POINTER_KEY && !key.startsWith(`snapshots/${liveId}/`))).toEqual([]);
    reads.release();
    expect((await readPointer(store)).current).toBe(liveId);
  });

  it("never corrupts the pointer when every CAS attempt loses the race", async () => {
    const { store, keys } = inMemoryObjectStore();
    const liveId = (await seed(store)).slice("snapshots/".length, -1);
    const fired = newFired();
    const result = await publishSnapshot(
      { query: fakeTableRows({ bangumi: [{ id: "w2" }] }), store: casLosing(store, fired) },
      { sourceRunId: "daily-2", createdAt: "2026-08-15T00:00:00Z" },
    );
    expect(fired.count).toBe(MAX_POINTER_CAS_ATTEMPTS);
    expect(result.status).toBe("stagingFailed");
    if (result.status !== "stagingFailed") throw new Error("expected stagingFailed");
    expect(result.reason).toContain("pointer contention");
    expect(await readPointer(store)).toMatchObject({ current: liveId, previous: null });
    expect(keys().filter((key) => key !== POINTER_KEY && !key.startsWith(`snapshots/${liveId}/`))).toEqual([]);
  });
});
