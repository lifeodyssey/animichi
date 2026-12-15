/**
 * A REAL Miniflare R2 bucket behind the production snapshot adapter, plus the
 * store gates the linearization suites need to make a race deterministic
 * (issue #1012, Astra r2).
 *
 * The same in-process bucket `snapshot-r2-adapter.node.test.ts` uses: the N/N-1
 * retention, the recycle fence and the task replay are all decided by real R2
 * object semantics (server upload timestamps, per-key etags, `onlyIf`), so the
 * adversarial interleavings must run against them rather than a fake that could
 * agree with a broken design. Gates pause ONE wrapped operation at a named
 * point and let the test run the other side of the race in between.
 */
import { expect } from "vitest";
import { Miniflare } from "miniflare";
import { r2ObjectStore, type ObjectStore } from "../../src/publish/object-store";
import { POINTER_KEY } from "../../src/publish/pointer";
import { readManifest } from "../../src/publish/snapshot-store";
import { placeholderRequestCf } from "../placeholder-request-cf";

/** One in-process R2 bucket wrapped in the production adapter; dispose in `afterEach`. */
export interface SnapshotBucket {
  store: ObjectStore;
  dispose: () => Promise<void>;
}

/** Boot Miniflare, open SNAPSHOT_BUCKET and wrap it exactly as the composition root does. */
export async function openSnapshotBucket(): Promise<SnapshotBucket> {
  const mf = new Miniflare({
    modules: true,
    script: "export default { async fetch() { return new Response('ok'); } }",
    r2Buckets: ["SNAPSHOT_BUCKET"],
    ...placeholderRequestCf,
  });
  const bucket = await mf.getR2Bucket("SNAPSHOT_BUCKET");
  return { store: r2ObjectStore(bucket as unknown as R2Bucket), dispose: () => mf.dispose() };
}

/** A one-shot hold: `reached` fires when the wrapped operation arrives, `release` lets it continue. */
export interface StoreGate {
  reached: Promise<void>;
  released: Promise<void>;
  hit: () => void;
  release: () => void;
}

/** Create a hold both sides of a race can coordinate on. */
export function storeGate(): StoreGate {
  let hit!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((settle) => { hit = settle; });
  const released = new Promise<void>((settle) => { release = settle; });
  return { reached, released, hit, release };
}

/** Wrap a store so its FIRST pointer compare-and-set pauses at the gate (the publish activation write). */
export function holdFirstPointerWrite(store: ObjectStore, gate: StoreGate): ObjectStore {
  let held = false;
  return {
    ...store,
    putIfMatch: async (key, entry, etag) => {
      if (key === POINTER_KEY && !held) {
        held = true;
        gate.hit();
        await gate.released;
      }
      return store.putIfMatch(key, entry, etag);
    },
  };
}

/** Wrap a store so its FIRST delete pauses at the gate (GC, between its fence claim and its sweep). */
export function holdFirstDelete(store: ObjectStore, gate: StoreGate): ObjectStore {
  let held = false;
  return {
    ...store,
    delete: async (key) => {
      if (!held) {
        held = true;
        gate.hit();
        await gate.released;
      }
      return store.delete(key);
    },
  };
}

/** Assert every object of a snapshot is readable: the manifest plus all six data objects (7 keys). */
export async function expectSnapshotComplete(store: ObjectStore, snapshotId: string): Promise<void> {
  const manifest = await readManifest(store, snapshotId);
  expect(manifest, `manifest of ${snapshotId}`).not.toBeNull();
  expect(manifest?.objects.length).toBe(6);
  const objects = await Promise.all((manifest?.objects ?? []).map((object) => store.get(object.key)));
  objects.forEach((entry, index) => { expect(entry, manifest?.objects[index]?.key).not.toBeNull(); });
  expect(await store.get(`snapshots/${snapshotId}/manifest.json`)).not.toBeNull();
}

/** Every key currently in the bucket, sorted. */
export async function bucketKeys(store: ObjectStore): Promise<string[]> {
  return [...(await store.list(""))].map((entry) => entry.key).sort();
}
