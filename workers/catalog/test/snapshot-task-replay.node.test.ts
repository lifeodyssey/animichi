/**
 * Publish-task replay (Astra r2 P1, issue #1012 AC3).
 *
 * Re-running one publish task must activate at most ONE version, even when a
 * different task's publish lands in between: the pointer carries a bounded
 * window of completed tasks committed in the SAME compare-and-set as the
 * activation, so a retry can recognise its own earlier activation after the
 * pointer's current/previous have already moved on. The retry must never
 * re-activate its new staging and never replace the newer version; once GC has
 * recycled the original manifest the answer is a definite `expired`.
 *
 * The concurrent replays run on a REAL Miniflare R2 bucket behind the
 * production adapter; the 64-record window boundary uses the in-memory store
 * seam so filling 64 tasks does not depend on real-R2 budget or wall clock.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { MAX_RECENT_TASKS, readPointer } from "../src/publish/pointer";
import { publishSnapshot, type PublishInput, type PublishResult } from "../src/publish/snapshot";
import { GC_UNREFERENCED_GRACE_MS, gcSnapshots } from "../src/publish/snapshot-gc";
import type { ObjectStore } from "../src/publish/object-store";
import { fakeTableRows } from "./fakes/fake-catalog-prisma";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";
import { bucketKeys, expectSnapshotComplete, openSnapshotBucket, type SnapshotBucket } from "./fakes/miniflare-snapshot";

const A: PublishInput = { sourceRunId: "daily-a", createdAt: "2026-08-14T00:00:00Z" };
const B: PublishInput = { sourceRunId: "daily-b", createdAt: "2026-08-15T00:00:00Z" };
const C: PublishInput = { sourceRunId: "daily-c", createdAt: "2026-08-16T00:00:00Z" };
/** Simulated later upload clock so the post-GC retry clears the fence deterministically. */
const RETRY_CLOCK_OFFSET_MS = 1_000;

let bucket: SnapshotBucket | undefined;

afterEach(async () => {
  await bucket?.dispose();
  bucket = undefined;
});

/** Open the bucket, remembering it for `afterEach`. */
async function openStore(): Promise<ObjectStore> {
  bucket = await openSnapshotBucket();
  return bucket.store;
}

/** The quality gate's fixture query; the pointer/GC code under test never reads it. */
function query(): CatalogPrisma {
  return fakeTableRows({ bangumi: [{ id: "w1" }] });
}

/** A nowMs safely beyond the grace window for objects the fixture just staged. */
function agedNowMs(): number {
  return Date.now() + GC_UNREFERENCED_GRACE_MS + 60_000;
}

/** The id and replay flag of a `published` outcome. */
function activation(result: PublishResult): { snapshotId: string; replayed: boolean } {
  if (result.status !== "published") throw new Error(`expected published, got ${result.status}`);
  return { snapshotId: result.snapshot.snapshotId, replayed: result.replayed };
}

/** Publish a fixture snapshot through the real publish path. */
async function publishOk(store: ObjectStore, input: PublishInput): Promise<string> {
  return activation(await publishSnapshot({ query: query(), store }, input)).snapshotId;
}

/** Assert the outcome is `expired` and return its reason. */
function expiredReason(result: PublishResult): string {
  if (result.status !== "expired") throw new Error(`expected expired, got ${result.status}`);
  return result.reason;
}

/** One of the distinct publish tasks used to fill the 64-record task window. */
function laterTask(index: number): PublishInput {
  return { sourceRunId: "daily-batch", createdAt: new Date(Date.UTC(2026, 8, 1, 0, 0, index)).toISOString() };
}

/** Shift listed upload times forward; the retry runs after the simulated GC clock jump. */
function uploadClockShifted(store: ObjectStore): ObjectStore {
  return {
    ...store,
    list: async (prefix) => (await store.list(prefix)).map((entry) => ({
      ...entry, uploadedAt: entry.uploadedAt + RETRY_CLOCK_OFFSET_MS,
    })),
  };
}

/** Assert the 64-record task window boundary: replay at 63, fresh activation after the 64th evicts. */
async function replayWindowBoundary(store: ObjectStore): Promise<void> {
  const aId = await publishOk(store, A);
  for (let index = 0; index < MAX_RECENT_TASKS - 1; index += 1) await publishOk(store, laterTask(index));
  const at63 = await readPointer(store);
  expect(at63.recentTasks).toHaveLength(MAX_RECENT_TASKS);
  expect(at63.recentTasks.some((task) => task.sourceRunId === A.sourceRunId)).toBe(true);
  expect(activation(await publishSnapshot({ query: query(), store }, A))).toEqual({ snapshotId: aId, replayed: true });

  const lastTaskId = await publishOk(store, laterTask(MAX_RECENT_TASKS - 1));
  const at64 = await readPointer(store);
  expect(at64.recentTasks).toHaveLength(MAX_RECENT_TASKS);
  expect(at64.recentTasks.some((task) => task.sourceRunId === A.sourceRunId)).toBe(false);
  expect(at64.current).toBe(lastTaskId);
  const swept = await gcSnapshots(store, 2, agedNowMs());
  expect(swept.deleted).toBe(63 * 7);
  expect(await store.get(`snapshots/${aId}/manifest.json`)).toBeNull();

  const retry = activation(await publishSnapshot({ query: query(), store: uploadClockShifted(store) }, A));
  expect(retry.replayed).toBe(false);
  expect(retry.snapshotId).not.toBe(aId);
  const pointer = await readPointer(store);
  expect(pointer.current).toBe(retry.snapshotId);
  expect(pointer.previous).toBe(lastTaskId);
  await expectSnapshotComplete(store, retry.snapshotId);
}

describe("publish-task replay (real R2)", () => {
  it("replays a task already activated instead of activating a second version over the newer publish", async () => {
    const store = await openStore();
    const aId = await publishOk(store, A);
    const bId = await publishOk(store, B);
    const keysBeforeRetry = await bucketKeys(store);

    const retry = activation(await publishSnapshot({ query: query(), store }, A));

    expect(retry).toEqual({ snapshotId: aId, replayed: true });
    const pointer = await readPointer(store);
    expect(pointer.current).toBe(bId);
    expect(pointer.previous).toBe(aId);
    expect(pointer.recentTasks.filter((task) => task.sourceRunId === A.sourceRunId)).toHaveLength(1);
    expect(await bucketKeys(store)).toEqual(keysBeforeRetry);
  });

  it("answers expired once GC recycled the original activation, still never replacing the newer publish", async () => {
    const store = await openStore();
    const aId = await publishOk(store, A);
    const bId = await publishOk(store, B);
    const cId = await publishOk(store, C);
    const keysBeforeReplay = await bucketKeys(store);

    const replay = activation(await publishSnapshot({ query: query(), store }, A));

    expect(replay).toEqual({ snapshotId: aId, replayed: true });
    await expectSnapshotComplete(store, aId);
    expect(await bucketKeys(store)).toEqual(keysBeforeReplay);
    expect((await readPointer(store)).current).toBe(cId);

    const swept = await gcSnapshots(store, 2, agedNowMs());
    expect(swept.deleted).toBe(7);
    expect(await store.get(`snapshots/${aId}/manifest.json`)).toBeNull();
    const keysAfterGc = await bucketKeys(store);

    const expired = await publishSnapshot({ query: query(), store }, A);

    expect(expiredReason(expired)).toContain("already activated");
    const pointer = await readPointer(store);
    expect(pointer.current).toBe(cId);
    expect(pointer.previous).toBe(bId);
    expect(await bucketKeys(store)).toEqual(keysAfterGc);
  });

  it("replays through 63 later tasks and treats a retry as fresh once the 64th evicts its record", async () => {
    await replayWindowBoundary(inMemoryObjectStore().store);
  });
});
