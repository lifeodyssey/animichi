/**
 * Lost-receipt linearization (Astra r2 P0, issue #1012 AC3/AC5).
 *
 * A pointer write that LANDED and then threw may have activated this attempt
 * and may already have been pushed into `previous` by a later publish or by an
 * operator rollback. Re-reading the pointer cannot tell "never activated" from
 * "activated, then superseded", and R2 has no multi-object transaction to
 * prove otherwise — so nothing may be deleted on that path. These two
 * interleavings pin exactly that: the 7 staged keys survive, and a rollback to
 * the landed version still reads a complete snapshot.
 *
 * A REAL Miniflare R2 bucket behind the production adapter; only the pointer
 * write's receipt is intercepted, after the write itself has landed.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { POINTER_KEY, readPointer } from "../src/publish/pointer";
import { publishSnapshot, rollbackToPrevious, type PublishInput, type PublishResult } from "../src/publish/snapshot";
import type { ObjectStore } from "../src/publish/object-store";
import { fakeTableRows } from "./fakes/fake-catalog-prisma";
import {
  expectSnapshotComplete, openSnapshotBucket, storeGate, type SnapshotBucket, type StoreGate,
} from "./fakes/miniflare-snapshot";

const LIVE: PublishInput = { sourceRunId: "daily-live", createdAt: "2026-08-13T00:00:00Z" };
const A: PublishInput = { sourceRunId: "daily-a", createdAt: "2026-08-14T00:00:00Z" };
const B: PublishInput = { sourceRunId: "daily-b", createdAt: "2026-08-15T00:00:00Z" };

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

/** A store whose FIRST pointer compare-and-set lands, pauses at the gate, then throws as a lost receipt. */
function receiptLostAfterLanding(store: ObjectStore, hold: StoreGate): ObjectStore {
  let lost = false;
  return {
    ...store,
    putIfMatch: async (key, entry, etag) => {
      if (key !== POINTER_KEY || lost) return store.putIfMatch(key, entry, etag);
      lost = true;
      await store.putIfMatch(key, entry, etag);
      hold.hit();
      await hold.released;
      throw new Error("injected: pointer write landed but its receipt was lost");
    },
  };
}

/** Publish a fixture snapshot through the real publish path. */
async function publishOk(store: ObjectStore, input: PublishInput): Promise<string> {
  const result = await publishSnapshot({ query: query(), store }, input);
  if (result.status !== "published") throw new Error(`fixture publish failed: ${result.status}`);
  return result.snapshot.snapshotId;
}

/** The current pointer id, asserted non-null so the test can use it as a string. */
async function currentId(store: ObjectStore): Promise<string> {
  const current = (await readPointer(store)).current;
  if (current === null) throw new Error("pointer has no current snapshot");
  return current;
}

/** Assert the outcome is a staging failure and return its reason. */
function stagingFailureReason(result: PublishResult): string {
  if (result.status !== "stagingFailed") throw new Error(`expected stagingFailed, got ${result.status}`);
  return result.reason;
}

describe("lost pointer receipt (real R2)", () => {
  it("keeps every key of a landed write that a later publish pushed into previous", async () => {
    const store = await openStore();
    await publishOk(store, LIVE);
    const hold = storeGate();
    const pending = publishSnapshot({ query: query(), store: receiptLostAfterLanding(store, hold) }, A);
    await hold.reached;
    const landedId = await currentId(store);

    const bId = await publishOk(store, B);
    hold.release();

    expect(stagingFailureReason(await pending)).toContain("pointer flip failed");
    const pointer = await readPointer(store);
    expect(pointer.current).toBe(bId);
    expect(pointer.previous).toBe(landedId);
    await expectSnapshotComplete(store, landedId);

    const rolled = await rollbackToPrevious({ query: query(), store });
    expect(rolled?.snapshotId).toBe(landedId);
    await expectSnapshotComplete(store, landedId);
  });

  it("keeps every key of a landed write that an operator rollback moved into previous", async () => {
    const store = await openStore();
    const liveId = await publishOk(store, LIVE);
    const hold = storeGate();
    const pending = publishSnapshot({ query: query(), store: receiptLostAfterLanding(store, hold) }, A);
    await hold.reached;
    const landedId = await currentId(store);

    const rolledBack = await rollbackToPrevious({ query: query(), store });
    expect(rolledBack?.snapshotId).toBe(liveId);
    hold.release();

    expect(stagingFailureReason(await pending)).toContain("pointer flip failed");
    const pointer = await readPointer(store);
    expect(pointer.current).toBe(liveId);
    expect(pointer.previous).toBe(landedId);
    await expectSnapshotComplete(store, landedId);

    const again = await rollbackToPrevious({ query: query(), store });
    expect(again?.snapshotId).toBe(landedId);
    await expectSnapshotComplete(store, landedId);
  });
});
