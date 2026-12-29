import { z } from "zod";
import { exportObjectKey, type ExportKind } from "../publish/candidate-export";
import { COMPATIBILITY, MANIFEST_SCHEMA_VERSION, type SnapshotManifest } from "../publish/manifest";
import { r2ObjectStore, type ObjectStore, type ObjectStoreEntry } from "../publish/object-store";
import { readPointer } from "../publish/pointer";
import { dataPrefix, readManifest } from "../publish/snapshot-store";

/** The only production operations available to the staging importer. */
export interface SnapshotReadService {
  currentManifest(): Promise<SnapshotManifest | null>;
  readObject(key: string): Promise<ObjectStoreEntry | null>;
}

export type SnapshotSource = SnapshotReadService;

const kinds = ["works", "points", "aliases", "series", "provenance", "media"] as const satisfies readonly ExportKind[];
const snapshotId = z.string().regex(/^snap-[A-Za-z0-9_-]+$/);
const descriptor = z.strictObject({
  kind: z.enum(kinds),
  key: z.string(),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  sizeBytes: z.int().positive(),
});
const manifestSchema = z.strictObject({
  snapshotId,
  sourceRunId: z.string().min(1),
  createdAt: z.iso.datetime(),
  schemaVersion: z.literal(MANIFEST_SCHEMA_VERSION),
  compatibility: z.strictObject({ min: z.literal(COMPATIBILITY.min), max: z.literal(COMPATIBILITY.max) }),
  counts: z.record(z.enum(kinds), z.int().nonnegative()),
  objects: z.array(descriptor).length(kinds.length),
});

export type PublicManifest = z.infer<typeof manifestSchema>;

/** Check the whole allowlist before following even one key, on either side of RPC. */
export function publicManifest(value: unknown): PublicManifest | null {
  const parsed = manifestSchema.safeParse(value);
  if (!parsed.success) return null;
  const { objects, snapshotId: id } = parsed.data;
  if (new Set(objects.map((object) => object.kind)).size !== kinds.length) return null;
  const prefix = dataPrefix(id);
  if (objects.some(({ key, kind }) => key !== exportObjectKey(prefix, kind))) return null;
  return parsed.data;
}

async function activeManifest(store: ObjectStore): Promise<PublicManifest | null> {
  const current = snapshotId.safeParse((await readPointer(store)).current);
  if (!current.success) return null;
  const manifest = publicManifest(await readManifest(store, current.data));
  return manifest?.snapshotId === current.data ? manifest : null;
}

/** Resolve again per read. A previous manifest grants no continuing access. */
export function r2SnapshotSource(bucket: R2Bucket): SnapshotSource {
  const store = r2ObjectStore(bucket);
  return {
    currentManifest: () => activeManifest(store),
    readObject: async (key) => {
      const active = await activeManifest(store);
      return active?.objects.some((object) => object.key === key) ? store.get(key) : null;
    },
  };
}

export function serviceSnapshotSource(service: SnapshotReadService): SnapshotSource {
  return {
    currentManifest: () => service.currentManifest(),
    readObject: (key) => service.readObject(key),
  };
}

/** Staging's own bucket is never an import source. */
export function snapshotSourceFor(env: { PROD_SNAPSHOT?: SnapshotReadService; SNAPSHOT_BUCKET?: R2Bucket }): SnapshotSource | null {
  return env.PROD_SNAPSHOT === undefined ? null : serviceSnapshotSource(env.PROD_SNAPSHOT);
}
