/**
 * An in-memory ObjectStore fake for the snapshot layer tests (issue #1012).
 *
 * Mirrors the full narrow surface — including the etag/upload-time facts the
 * pointer's compare-and-set and GC's grace window depend on — so reachability
 * GC, candidate cleanup, pointer atomicity, and the publish/GC races are
 * verifiable without a live R2 bucket. putIfMatch follows the real R2 onlyIf
 * contract (precondition failure resolves false, nothing thrown), and the
 * upload clock is injectable so a test can age keys past the grace window
 * deterministically, without sleeping.
 */
import type { ObjectStore, ObjectStoreEntry, StoredObject } from "../../src/publish/object-store";

/** The injectable upload clock; every staged object records its read as its upload time. */
export type FakeClock = () => number;

/** Create an in-memory object store over a Map of key -> stored object, returning helpers to inspect stored keys. */
export function inMemoryObjectStore(clock: FakeClock = Date.now): {
  store: ObjectStore;
  keys: () => string[];
  size: (key: string) => number;
} {
  const blobs = new Map<string, StoredObject>();
  let nextEtag = 0;
  const freshEtag = (): string => {
    nextEtag += 1;
    return "e" + String(nextEtag);
  };
  const store: ObjectStore = {
    put: (key, entry) => {
      blobs.set(key, storedObject(entry, freshEtag(), clock()));
      return Promise.resolve();
    },
    get: (key) => Promise.resolve(blobs.get(key)?.entry ?? null),
    getWithEtag: (key) => Promise.resolve(blobs.get(key) ?? null),
    putIfMatch: (key, entry, etag) => {
      const current = blobs.get(key);
      const matches = etag === null ? current === undefined : current?.etag === etag;
      if (!matches) return Promise.resolve(false);
      blobs.set(key, storedObject(entry, freshEtag(), clock()));
      return Promise.resolve(true);
    },
    list: (prefix) =>
      Promise.resolve(
        [...blobs.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, object]) => ({ key, uploadedAt: object.uploadedAt }))
          .sort((a, b) => a.key.localeCompare(b.key)),
      ),
    delete: (key) => {
      blobs.delete(key);
      return Promise.resolve();
    },
  };
  return {
    store,
    keys: () => [...blobs.keys()].sort((a, b) => a.localeCompare(b)),
    size: (key) => blobs.get(key)?.entry.body.byteLength ?? 0,
  };
}

/** Wrap stored bytes with the metadata a conditional write or a GC pass needs. */
function storedObject(entry: ObjectStoreEntry, etag: string, uploadedAt: number): StoredObject {
  return { entry, etag, uploadedAt };
}

/** Decode a stored object's bytes to text (for assertions). */
export function entryText(body: ArrayBuffer): string {
  return new TextDecoder().decode(body);
}
