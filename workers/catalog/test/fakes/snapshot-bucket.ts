/**
 * The snapshot bucket the HTTP snapshot surface reads (`SNAPSHOT_BUCKET`), in
 * memory, for the worker tests that drive `GET /catalog/snapshot` and
 * `POST /catalog/snapshot/rollback` through the real app. Honours the parts of
 * the real R2 contract the snapshot layer leans on: per-object etags,
 * `onlyIf` conditional puts (null = the precondition failed, nothing written),
 * and per-key upload times.
 */
import { r2ObjectStore } from "../../src/publish/object-store";
import { publishSnapshot } from "../../src/publish/snapshot";
import { fakeTableRows } from "./fake-catalog-prisma";

/** An in-memory R2Bucket with the operations `r2ObjectStore` uses. */
export function makeSnapshotBucket(): R2Bucket {
  const blobs = new Map<string, { body: ArrayBuffer; etag: string; uploaded: Date }>();
  let nextEtag = 0;
  const freshEtag = (): string => {
    nextEtag += 1;
    return "e" + String(nextEtag);
  };
  const bucket = {
    put: (key: string, value: ArrayBuffer, options?: { onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string } }) => {
      const current = blobs.get(key);
      if (options?.onlyIf?.etagDoesNotMatch === "*" && current !== undefined) return Promise.resolve(null);
      if (options?.onlyIf?.etagMatches !== undefined && current?.etag !== options.onlyIf.etagMatches) return Promise.resolve(null);
      const etag = freshEtag();
      blobs.set(key, { body: value, etag, uploaded: new Date() });
      return Promise.resolve({ key, etag, size: value.byteLength, httpMetadata: null });
    },
    get: (key: string) => {
      const object = blobs.get(key);
      if (object === undefined) return Promise.resolve(null);
      return Promise.resolve({
        key, etag: object.etag, uploaded: object.uploaded, size: object.body.byteLength,
        body: object.body, arrayBuffer: () => Promise.resolve(object.body), httpMetadata: null,
      });
    },
    list: (opts: { prefix?: string } = {}) => {
      const keys = [...blobs.keys()].filter((k) => k.startsWith(opts.prefix ?? "")).sort();
      return Promise.resolve({
        objects: keys.map((key) => ({ key, size: blobs.get(key)?.body.byteLength ?? 0, uploaded: blobs.get(key)?.uploaded })),
        truncated: false,
      });
    },
    delete: (key: string) => {
      blobs.delete(key);
      return Promise.resolve();
    },
  };
  return bucket as unknown as R2Bucket;
}

/**
 * Publish `daily-1` then `daily-2` into `bucket` and return their immutable
 * snapshot ids: the first activation becomes the previous snapshot and the
 * second the current one. Snapshot ids are nonce-unique per publish attempt
 * (`src/publish/pointer.ts`), so callers must read the ids this returns rather
 * than derive them from the run ids.
 */
export async function publishTwoSnapshots(bucket: R2Bucket): Promise<{ firstId: string; secondId: string }> {
  const query = fakeTableRows({ bangumi: [{ id: "w1", title: "Lucky Star" }] });
  const store = r2ObjectStore(bucket);
  const first = await publishSnapshot({ query, store }, { sourceRunId: "daily-1", createdAt: "2026-08-14T00:00:00Z" });
  const second = await publishSnapshot({ query, store }, { sourceRunId: "daily-2", createdAt: "2026-08-15T00:00:00Z" });
  if (first.status !== "published" || second.status !== "published") throw new Error("test fixture publish did not activate");
  return { firstId: first.snapshot.snapshotId, secondId: second.snapshot.snapshotId };
}
