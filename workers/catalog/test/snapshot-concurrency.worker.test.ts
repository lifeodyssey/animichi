/**
 * Snapshot publish/rollback/GC race regressions (issue #1012, Astra r1).
 *
 * Deterministic interleavings of the real Workers concurrency hazards the r1
 * review reproduced: a GC passing while a publish is mid-flight must not be
 * able to delete that publish's objects (either pointer version), a late
 * pointer write must not clobber a concurrent activation (compare-and-set
 * retries instead), a same-task duplicate must replay the winner instead of
 * double-activating, and a concurrent rollback must retry against the newest
 * pointer. Every race is driven by hand-held promises on the store seam — no
 * sleeps, no timing: the gates hold exactly one store operation at a time.
 */
import { describe, expect, it } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import type { ObjectStore } from "../src/publish/object-store";
import { publishSnapshot, readManifest, rollbackToPrevious } from "../src/publish/snapshot";
import { gcSnapshots, GC_UNREFERENCED_GRACE_MS } from "../src/publish/snapshot-gc";
import { readPointer, POINTER_KEY } from "../src/publish/pointer";
import { fakeTableRows } from "./fakes/fake-catalog-prisma";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";

/** A hand-held promise the test resolves to release a held store operation. */
function defer(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => { resolve = settle; });
  return { promise, resolve };
}

/** The seams a test can hold or observe on the store: pointer reads/writes, staging completion, GC's list. */
interface Gate {
  onPointerRead?: () => void;
  onStaged?: (manifestKey: string) => void;
  holdPointerWrite?: Promise<void>;
  holdList?: Promise<void>;
}

/** Wrap a store so the gated operations pause on the test's held promises; everything else passes straight through. */
function gateStore(store: ObjectStore, gate: Gate): ObjectStore {
  const holdWrite = () => gate.holdPointerWrite ?? Promise.resolve();
  const pointerPut = <T>(write: () => Promise<T>) => holdWrite().then(write);
  return {
    put: (key, entry) => (key === POINTER_KEY ? pointerPut(() => store.put(key, entry)) : observeStaged(store, gate, key, entry)),
    get: (key) => (key === POINTER_KEY ? (gate.onPointerRead?.(), store.get(key)) : store.get(key)),
    getWithEtag: (key) => (key === POINTER_KEY ? (gate.onPointerRead?.(), store.getWithEtag(key)) : store.getWithEtag(key)),
    putIfMatch: (key, entry, etag) => (key === POINTER_KEY ? pointerPut(() => store.putIfMatch(key, entry, etag)) : store.putIfMatch(key, entry, etag)),
    list: (prefix) => (gate.holdList ? gate.holdList.then(() => store.list(prefix)) : store.list(prefix)),
    delete: (key) => store.delete(key),
  };
}

/** Pass a non-pointer put through, announcing the candidate's manifest once staged. */
function observeStaged(store: ObjectStore, gate: Gate, key: string, entry: ObjectStoreEntryLike): Promise<void> {
  if (key.endsWith("/manifest.json")) gate.onStaged?.(key);
  return store.put(key, entry);
}
type ObjectStoreEntryLike = Parameters<ObjectStore["put"]>[1];

/** A GC nowMs safely beyond the grace window, so only pointer retention protects the live snapshots. */
const agedNowMs = () => GC_UNREFERENCED_GRACE_MS + Date.now();

/** Assert every object of a snapshot is readable: manifest + all six data objects (7 keys). */
async function expectSnapshotComplete(store: ObjectStore, snapshotId: string): Promise<void> {
  const manifest = await readManifest(store, snapshotId);
  expect(manifest, `manifest of ${snapshotId}`).not.toBeNull();
  expect(manifest?.objects.length).toBe(6);
  const objectKeys = [...(manifest?.objects ?? [])].map((object) => object.key);
  const objects = await Promise.all(objectKeys.map((key) => store.get(key)));
  objects.forEach((entry, index) => {
    expect(entry, objectKeys[index]).not.toBeNull();
  });
  const manifestEntry = await store.get(`snapshots/${snapshotId}/manifest.json`);
  expect(manifestEntry).not.toBeNull();
}

const DAY = "T00:00:00Z";

describe("gcSnapshots races with an in-flight publish (Astra r1 interleavings)", () => {
  it("keeps a snapshot that activated between the GC's pointer read and its list (interleaving 1)", async () => {
    const { store } = inMemoryObjectStore();
    const query: CatalogPrisma = fakeTableRows({ bangumi: [{ id: "w1", title: "Lucky Star" }] });
    const first = await publishSnapshot({ query, store }, { sourceRunId: "daily-1", createdAt: `2026-08-14${DAY}` });
    if (first.status !== "published") throw new Error("test fixture publish did not activate");
    const gcReadPointer = defer();
    const letGcList = defer();
    const gcStore = gateStore(store, { onPointerRead: gcReadPointer.resolve, holdList: letGcList.promise });
    const gcPromise = gcSnapshots(gcStore, 2, agedNowMs());
    await gcReadPointer.promise;
    const second = await publishSnapshot({ query, store }, { sourceRunId: "daily-2", createdAt: `2026-08-15${DAY}` });
    if (second.status !== "published") throw new Error("test fixture publish did not activate");
    letGcList.resolve();
    const result = await gcPromise;
    expect(result.deleted).toBe(0);
    await expectSnapshotComplete(store, second.snapshot.snapshotId);
    await expectSnapshotComplete(store, first.snapshot.snapshotId);
  });

  it("keeps a fully staged candidate whose pointer flip has not landed yet (interleaving 2)", async () => {
    const { store } = inMemoryObjectStore();
    const query: CatalogPrisma = fakeTableRows({ bangumi: [{ id: "w1", title: "Lucky Star" }] });
    const first = await publishSnapshot({ query, store }, { sourceRunId: "daily-1", createdAt: `2026-08-14${DAY}` });
    if (first.status !== "published") throw new Error("test fixture publish did not activate");
    const staged = defer();
    const letPublishWrite = defer();
    const gated = gateStore(store, { onStaged: staged.resolve, holdPointerWrite: letPublishWrite.promise });
    const publishPromise = publishSnapshot({ query, store: gated }, { sourceRunId: "daily-2", createdAt: `2026-08-15${DAY}` });
    await staged.promise;
    const result = await gcSnapshots(store, 2);
    expect(result.deleted).toBe(0);
    letPublishWrite.resolve();
    const second = await publishPromise;
    expect(second.status).toBe("published");
    if (second.status !== "published") throw new Error("test fixture publish did not activate");
    await expectSnapshotComplete(store, second.snapshot.snapshotId);
    await expectSnapshotComplete(store, first.snapshot.snapshotId);
  });
});

describe("publishSnapshot pointer races (Astra r1 interleavings)", () => {
  it("a late pointer write keeps the concurrent winner as previous instead of clobbering it", async () => {
    const { store } = inMemoryObjectStore();
    const query: CatalogPrisma = fakeTableRows({ bangumi: [{ id: "w1", title: "Lucky Star" }] });
    const first = await publishSnapshot({ query, store }, { sourceRunId: "daily-1", createdAt: `2026-08-14${DAY}` });
    if (first.status !== "published") throw new Error("test fixture publish did not activate");
    const staged = defer();
    const letLateWrite = defer();
    const gated = gateStore(store, { onStaged: staged.resolve, holdPointerWrite: letLateWrite.promise });
    const latePromise = publishSnapshot({ query, store: gated }, { sourceRunId: "daily-2", createdAt: `2026-08-15${DAY}` });
    await staged.promise;
    const winner = await publishSnapshot({ query, store }, { sourceRunId: "daily-3", createdAt: `2026-08-16${DAY}` });
    if (winner.status !== "published") throw new Error("test fixture publish did not activate");
    letLateWrite.resolve();
    const late = await latePromise;
    expect(late.status).toBe("published");
    if (late.status !== "published") throw new Error("test fixture publish did not activate");
    expect(await readPointer(store)).toMatchObject({ current: late.snapshot.snapshotId, previous: winner.snapshot.snapshotId });
    await expectSnapshotComplete(store, winner.snapshot.snapshotId);
    await expectSnapshotComplete(store, first.snapshot.snapshotId);
  });

  it("a same-task duplicate replays the winner instead of activating a second time", async () => {
    const { store, keys } = inMemoryObjectStore();
    const query: CatalogPrisma = fakeTableRows({ bangumi: [{ id: "w1", title: "Lucky Star" }] });
    const input = { sourceRunId: "daily-2", createdAt: `2026-08-15${DAY}` } as const;
    const first = await publishSnapshot({ query, store }, { sourceRunId: "daily-1", createdAt: `2026-08-14${DAY}` });
    if (first.status !== "published") throw new Error("test fixture publish did not activate");
    let duplicatePrefix = "";
    const staged = defer();
    const letDuplicateWrite = defer();
    const gated = gateStore(store, {
      onStaged: (manifestKey) => { duplicatePrefix = manifestKey.replace(/manifest\.json$/, ""); staged.resolve(); },
      holdPointerWrite: letDuplicateWrite.promise,
    });
    const duplicatePromise = publishSnapshot({ query, store: gated }, input);
    await staged.promise;
    const winner = await publishSnapshot({ query, store }, input);
    if (winner.status !== "published") throw new Error("test fixture publish did not activate");
    letDuplicateWrite.resolve();
    const duplicate = await duplicatePromise;
    expect(duplicate.status).toBe("published");
    if (duplicate.status !== "published") throw new Error("test fixture publish did not activate");
    expect(duplicate.snapshot.snapshotId).toBe(winner.snapshot.snapshotId);
    expect(await readPointer(store)).toMatchObject({ current: winner.snapshot.snapshotId, previous: first.snapshot.snapshotId });
    expect(keys().some((key) => key.startsWith(duplicatePrefix))).toBe(false);
    await expectSnapshotComplete(store, winner.snapshot.snapshotId);
  });
});

describe("rollbackToPrevious pointer races (Astra r1 interleavings)", () => {
  it("a concurrent publish wins the pointer and the retry rolls back to it, keeping previous", async () => {
    const { store } = inMemoryObjectStore();
    const query: CatalogPrisma = fakeTableRows({ bangumi: [{ id: "w1", title: "Lucky Star" }] });
    const first = await publishSnapshot({ query, store }, { sourceRunId: "daily-1", createdAt: `2026-08-14${DAY}` });
    const second = await publishSnapshot({ query, store }, { sourceRunId: "daily-2", createdAt: `2026-08-15${DAY}` });
    if (first.status !== "published" || second.status !== "published") throw new Error("test fixture publish did not activate");
    const rollbackRead = defer();
    const letRollbackWrite = defer();
    const gated = gateStore(store, { onPointerRead: rollbackRead.resolve, holdPointerWrite: letRollbackWrite.promise });
    const rollbackPromise = rollbackToPrevious({ query, store: gated });
    await rollbackRead.promise;
    const third = await publishSnapshot({ query, store }, { sourceRunId: "daily-3", createdAt: `2026-08-16${DAY}` });
    if (third.status !== "published") throw new Error("test fixture publish did not activate");
    letRollbackWrite.resolve();
    const rolledBack = await rollbackPromise;
    expect(rolledBack?.snapshotId).toBe(second.snapshot.snapshotId);
    expect(await readPointer(store)).toMatchObject({ current: second.snapshot.snapshotId, previous: third.snapshot.snapshotId });
    await expectSnapshotComplete(store, third.snapshot.snapshotId);
    await expectSnapshotComplete(store, second.snapshot.snapshotId);
  });
});
