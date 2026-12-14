/**
 * Recycle-fence linearization (Astra r2 P0, issue #1012 AC4/AC6).
 *
 * GC and publish contend for the SAME pointer object through the same ETag
 * compare-and-set: before GC deletes any candidate key it must advance the
 * pointer's `gcBeforeMs` fence past that prefix's newest upload, in a CAS that
 * also re-checks the prefix is still unreferenced; and publish must refuse to
 * activate a candidate uploaded at or before that fence. Exactly one side wins
 * each race, so a publish that reports `published` can never lose keys to GC.
 *
 * A REAL Miniflare R2 bucket: what makes the race real is R2's own ETag and
 * server-upload timestamps, so only one store operation is held at a time.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { readPointer } from "../src/publish/pointer";
import { publishSnapshot, type PublishInput, type PublishResult } from "../src/publish/snapshot";
import { GC_UNREFERENCED_GRACE_MS, gcSnapshots } from "../src/publish/snapshot-gc";
import type { ObjectStore } from "../src/publish/object-store";
import { textToArrayBuffer } from "../src/publish/bytes";
import { fakeTableRows } from "./fakes/fake-catalog-prisma";
import {
  bucketKeys, expectSnapshotComplete, holdFirstDelete, holdFirstPointerWrite, openSnapshotBucket, storeGate,
  type SnapshotBucket, type StoreGate,
} from "./fakes/miniflare-snapshot";

const LIVE: PublishInput = { sourceRunId: "daily-live", createdAt: "2026-08-13T00:00:00Z" };
const CANDIDATE: PublishInput = { sourceRunId: "daily-candidate", createdAt: "2026-08-14T00:00:00Z" };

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

/** Publish a fixture snapshot through the real publish path and return its id. */
async function publishOk(store: ObjectStore, input: PublishInput): Promise<string> {
  const result = await publishSnapshot({ query: query(), store }, input);
  if (result.status !== "published") throw new Error(`fixture publish failed: ${result.status}`);
  return result.snapshot.snapshotId;
}

/** Assert the outcome is `expired` and return its reason. */
function expiredReason(result: PublishResult): string {
  if (result.status !== "expired") throw new Error(`expected expired, got ${result.status}`);
  return result.reason;
}

/** Assert the outcome is a fresh activation and return its snapshot id. */
function publishedId(result: PublishResult): string {
  if (result.status !== "published") throw new Error(`expected published, got ${result.status}`);
  return result.snapshot.snapshotId;
}

/** The snapshot prefix the in-flight attempt staged, i.e. every id except the live one. */
function stagedPrefix(keys: readonly string[], liveId: string): string {
  const foreign = keys
    .filter((key) => key.split("/").length >= 3)
    .map((key) => key.split("/")[1])
    .find((id): id is string => id !== undefined && id !== liveId);
  if (foreign === undefined) throw new Error("no in-flight snapshot prefix was staged");
  return foreign;
}

/** Start a publish whose pointer write is held at the gate; it has finished staging when its gate is reached. */
async function heldPublish(
  store: ObjectStore, input: PublishInput,
): Promise<{ candidateGate: StoreGate; pending: Promise<PublishResult> }> {
  const candidateGate = storeGate();
  const pending = publishSnapshot({ query: query(), store: holdFirstPointerWrite(store, candidateGate) }, input);
  await candidateGate.reached;
  return { candidateGate, pending };
}

/** Fence wins the ETag race: the held publish is refused and GC sweeps all 7 candidate keys. */
async function fenceWinsScenario(store: ObjectStore): Promise<void> {
  const liveId = await publishOk(store, LIVE);
  const { candidateGate, pending } = await heldPublish(store, CANDIDATE);
  const candidateId = stagedPrefix(await bucketKeys(store), liveId);
  const gcGate = storeGate();
  const gc = gcSnapshots(holdFirstDelete(store, gcGate), 2, agedNowMs());
  try {
    await gcGate.reached;
    candidateGate.release();
    const refused = await pending;
    gcGate.release();

    expect(expiredReason(refused)).toContain("recycle fence");
    expect((await gc).deleted).toBe(7);
    expect((await readPointer(store)).current).toBe(liveId);
    await expectSnapshotComplete(store, liveId);
    expect((await bucketKeys(store)).some((key) => key.startsWith(`snapshots/${candidateId}/`))).toBe(false);
  } finally {
    candidateGate.release();
    gcGate.release();
    await Promise.allSettled([pending, gc]);
  }
}

/** Publish wins the ETag race before the fence CAS: GC drops the candidate and deletes nothing. */
async function publishWinsScenario(store: ObjectStore): Promise<void> {
  const liveId = await publishOk(store, LIVE);
  const { candidateGate, pending } = await heldPublish(store, CANDIDATE);
  const gcGate = storeGate();
  const gc = gcSnapshots(holdFirstPointerWrite(store, gcGate), 2, agedNowMs());
  try {
    await gcGate.reached;
    candidateGate.release();
    const candidateId = publishedId(await pending);
    gcGate.release();

    expect((await gc).deleted).toBe(0);
    const pointer = await readPointer(store);
    expect(pointer.current).toBe(candidateId);
    expect(pointer.previous).toBe(liveId);
    await expectSnapshotComplete(store, candidateId);
  } finally {
    candidateGate.release();
    gcGate.release();
    await Promise.allSettled([pending, gc]);
  }
}

describe("recycle fence (real R2)", () => {
  it("keeps an unreferenced prefix through the last millisecond of the grace window and sweeps it at the boundary", async () => {
    const store = await openStore();
    const key = "snapshots/snap-boundary/data/works.json";
    await store.put(key, { body: textToArrayBuffer("[]"), contentType: "application/json" });
    const stored = await store.getWithEtag(key);
    if (stored === null) throw new Error("fixture object did not land");

    const within = await gcSnapshots(store, 2, stored.uploadedAt + GC_UNREFERENCED_GRACE_MS - 1);
    expect(within.deleted).toBe(0);
    expect(await store.get(key)).not.toBeNull();

    const atBoundary = await gcSnapshots(store, 2, stored.uploadedAt + GC_UNREFERENCED_GRACE_MS);
    expect(atBoundary.deleted).toBe(1);
    expect(await store.get(key)).toBeNull();
    expect((await readPointer(store)).gcBeforeMs).toBeGreaterThan(stored.uploadedAt);
  });

  it("refuses to activate a candidate the GC fence already claimed", async () => {
    await fenceWinsScenario(await openStore());
  });

  it("drops the candidate from the sweep when a publish activates it before the fence CAS", async () => {
    await publishWinsScenario(await openStore());
  });
});
