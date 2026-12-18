/**
 * The immutable-snapshot object store seam (issue #1012, AC4/AC6).
 *
 * Immutable catalog snapshots — the exported row objects, the manifest, and the
 * atomic current/previous pointer — live in R2, the same bucket family as the
 * lazy-cached point photos (catalog-media, see ../media/img.ts). Production
 * wraps the real R2Bucket binding; tests inject an in-memory fake so the GC +
 * failed-publish lifecycle is verifiable without a live bucket.
 *
 * The seam stays narrow but carries the two facts its concurrency safety
 * depends on: every read can carry the R2 etag a conditional write must match,
 * and every listed key carries its upload time, so a GC pass can protect the
 * staging of an in-flight publish. putIfMatch mirrors the R2
 * `put(..., { onlyIf })` contract exactly: a failed precondition resolves
 * false and writes nothing (the binding does not throw), while a thrown error
 * leaves the write's outcome genuinely unknown — including the case where the
 * object landed and only the receipt was lost.
 */

/** A stored object: bytes + optional content type. */
export interface ObjectStoreEntry {
  body: ArrayBuffer;
  contentType?: string;
}

/** A listed key with the metadata pointer safety depends on: when it was uploaded. */
export interface ObjectStoreKey {
  key: string;
  /** Epoch milliseconds of the upload. */
  uploadedAt: number;
}

/** A stored object with the etag a conditional rewrite must match. */
export interface StoredObject {
  entry: ObjectStoreEntry;
  /** Opaque version token; pass it back through putIfMatch to make the rewrite conditional. */
  etag: string;
  /** Epoch milliseconds of the upload. */
  uploadedAt: number;
}

/** The narrow object-store surface the snapshot layer depends on. */
export interface ObjectStore {
  put(key: string, entry: ObjectStoreEntry): Promise<void>;
  get(key: string): Promise<ObjectStoreEntry | null>;
  /** Read with the etag (and upload time) a conditional write needs. */
  getWithEtag(key: string): Promise<StoredObject | null>;
  /**
   * Compare-and-set write: lands only when etag still identifies the stored
   * object; etag null means create-only (the key must not exist yet). Resolves
   * false when the precondition failed — nothing was written.
   */
  putIfMatch(key: string, entry: ObjectStoreEntry, etag: string | null): Promise<boolean>;
  /** Every key under prefix with its upload time (the prefix itself may match). */
  list(prefix: string): Promise<readonly ObjectStoreKey[]>;
  delete(key: string): Promise<void>;
}

/** Adapter over the Cloudflare R2Bucket binding. */
export function r2ObjectStore(bucket: R2Bucket): ObjectStore {
  return {
    put: async (key, entry) => {
      await bucket.put(key, entry.body, httpMetadataOf(entry));
    },
    get: async (key) => {
      const object = await bucket.get(key);
      if (object === null) return null;
      return { body: await object.arrayBuffer(), contentType: object.httpMetadata?.contentType };
    },
    getWithEtag: async (key) => {
      const object = await bucket.get(key);
      if (object === null) return null;
      return {
        entry: { body: await object.arrayBuffer(), contentType: object.httpMetadata?.contentType },
        etag: object.etag,
        uploadedAt: object.uploaded.getTime(),
      };
    },
    putIfMatch: async (key, entry, etag) => {
      const onlyIf: R2Conditional = etag === null ? { etagDoesNotMatch: "*" } : { etagMatches: etag };
      const written = await bucket.put(key, entry.body, { ...httpMetadataOf(entry), onlyIf });
      return written !== null;
    },
    list: async (prefix) => {
      const keys: ObjectStoreKey[] = [];
      let cursor: string | undefined;
      do {
        const page = await bucket.list({ prefix, cursor });
        for (const object of page.objects) keys.push({ key: object.key, uploadedAt: object.uploaded.getTime() });
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor !== undefined);
      return keys;
    },
    delete: async (key) => {
      await bucket.delete(key);
    },
  };
}

/** The httpMetadata a stored entry carries, when it declares a content type. */
function httpMetadataOf(entry: ObjectStoreEntry): { httpMetadata?: R2HTTPMetadata } {
  return entry.contentType === undefined ? {} : { httpMetadata: { contentType: entry.contentType } };
}
