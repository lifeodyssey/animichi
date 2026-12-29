/**
 * Partial-staging GC regressions (issue #1012 AC4/AC6).
 *
 * A publish stages seven keys one PUT at a time; a concurrent publish plus GC
 * can reclaim already-staged keys between any two PUTs once they leave the
 * grace window. Resuming that attempt must never activate the now-incomplete
 * manifest: staging verification checks every expected key by name and takes
 * the earliest upload among those keys, not among whatever keys happen to
 * survive.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { importSnapshot } from "../src/import/import-snapshot";
import { readPointer } from "../src/publish/pointer";
import { publishSnapshot, readCurrentSnapshot, type PublishInput, type PublishResult } from "../src/publish/snapshot";
import { gcSnapshots } from "../src/publish/snapshot-gc";
import type { ObjectStore } from "../src/publish/object-store";
import { fakeTableRows } from "./fakes/fake-catalog-prisma";
import { expectSnapshotComplete, openSnapshotBucket, type SnapshotBucket } from "./fakes/miniflare-snapshot";

const SEED: PublishInput = { sourceRunId: "daily-2026-12-14", createdAt: "2026-12-14T00:00:00.000Z" };
const A: PublishInput = { sourceRunId: "daily-2026-12-14", createdAt: "2026-12-14T00:01:00.000Z" };
const B: PublishInput = { sourceRunId: "daily-2026-12-14", createdAt: "2026-12-14T00:12:00.000Z" };
/** Grace (600 s) plus 60 s: every key staged before the trigger is reclaimable. */
const GRACE_PLUS_MS = 660_000;
/** Simulated stall: resumed uploads happen after the GC fence's millisecond. */
const RESUME_OFFSET_MS = 1_000;
const PUT_POSITIONS = [1, 2, 3, 4, 5, 6] as const;

let bucket: SnapshotBucket | undefined;

afterEach(async () => {
  await bucket?.dispose();
  bucket = undefined;
});

/** The quality gate and import fixtures: one work with provenance rows. */
function query(): CatalogPrisma {
  return fakeTableRows({
    bangumi: [{ id: "w1", title: "Lucky Star" }],
    points: [{ id: "p1", name: "gate", bangumiId: "w1", latitude: 36.1, longitude: 139.6, episode: 1 }],
    catalog_provenance: [
      { scope: "work", entityId: "w1", workId: "w1", source: "bangumi", capturedAt: SEED.createdAt },
      { scope: "point", entityId: "p1", workId: "w1", source: "anitabi", capturedAt: SEED.createdAt },
    ],
  });
}

/** Open the bucket, remembering it for `afterEach`. */
async function openStore(): Promise<ObjectStore> {
  bucket = await openSnapshotBucket();
  return bucket.store;
}

/** Assert a published outcome and return it. */
function publishedResult(result: PublishResult): Extract<PublishResult, { status: "published" }> {
  if (result.status !== "published") throw new Error(`expected published, got ${result.status}`);
  return result;
}

/** Assert the pointer names a snapshot and return its id. */
function currentId(value: string | null): string {
  if (value === null) throw new Error("expected a current snapshot");
  return value;
}

/** The production SnapshotSource over the test's real R2 bucket. */
function importSource(store: ObjectStore) {
  return {
    currentManifest: () => readCurrentSnapshot({ query: query(), store }),
    readObject: (key: string) => store.get(key),
  };
}

/**
 * After the n-th successful PUT of A's staging, run B's publish and GC with its
 * clock past the grace window (now = the n-th key's upload + 660 s), then let A
 * resume with a simulated later upload clock.
 */
function gcAfterNthPut(store: ObjectStore, n: number): ObjectStore {
  let puts = 0;
  let reclaimed = false;
  return {
    ...store,
    put: async (key, entry) => {
      await store.put(key, entry);
      puts += 1;
      if (puts !== n) return;
      const last = await store.getWithEtag(key);
      if (last === null) throw new Error(`staged key missing: ${key}`);
      expect((await publishSnapshot({ query: query(), store }, B)).status).toBe("published");
      await gcSnapshots(store, 2, last.uploadedAt + GRACE_PLUS_MS);
      reclaimed = true;
    },
    list: async (prefix) => (await store.list(prefix)).map((entry) => ({
      ...entry, uploadedAt: entry.uploadedAt + (reclaimed ? RESUME_OFFSET_MS : 0),
    })),
  };
}

/** The retry's uploads happen after the GC fence, independent of wall-clock ms. */
function uploadClockShifted(store: ObjectStore): ObjectStore {
  return {
    ...store,
    list: async (prefix) => (await store.list(prefix)).map((entry) => ({
      ...entry, uploadedAt: entry.uploadedAt + RESUME_OFFSET_MS,
    })),
  };
}

describe("partial staging reclaimed by GC (real R2)", () => {
  it.each(PUT_POSITIONS)("never activates the incomplete snapshot when GC reclaims after PUT #%i", async (n) => {
    const store = await openStore();
    const seedId = publishedResult(await publishSnapshot({ query: query(), store }, SEED)).snapshot.snapshotId;
    const result = await publishSnapshot({ query: query(), store: gcAfterNthPut(store, n) }, A);

    expect(result.status).toBe("stagingFailed");
    const pointer = await readPointer(store);
    const bId = currentId(pointer.current);
    expect(bId).not.toBe(seedId);
    expect(pointer.previous).toBe(seedId);
    await expectSnapshotComplete(store, bId);
    await expectSnapshotComplete(store, seedId);
    const imported = await importSnapshot(importSource(store), query(), { switchCatalog: () => Promise.resolve("imported") });
    expect(imported.status).toBe("imported");

    const retry = publishedResult(
      await publishSnapshot({ query: query(), store: uploadClockShifted(store) }, A),
    );
    expect(retry.replayed).toBe(false);
    expect(retry.snapshot.snapshotId).not.toBe(bId);
    const afterRetry = await readPointer(store);
    expect(afterRetry.current).toBe(retry.snapshot.snapshotId);
    expect(afterRetry.previous).toBe(bId);
    await expectSnapshotComplete(store, retry.snapshot.snapshotId);
  });
});
