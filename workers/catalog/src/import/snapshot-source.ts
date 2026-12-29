import { hasExactKeys, isUtcTimestamp, nonblank } from "./snapshot-fields";
import { exportObjectKey, type ExportKind } from "../publish/candidate-export";
import { COMPATIBILITY, MANIFEST_SCHEMA_VERSION, type ManifestObject, type SnapshotManifest } from "../publish/manifest";
import { r2ObjectStore, type ObjectStore, type ObjectStoreEntry } from "../publish/object-store";
import { readPointer } from "../publish/pointer";
import { dataPrefix, readManifest } from "../publish/snapshot-store";

/** The only production operations available to the staging importer. */
export interface SnapshotReadService {
  currentManifest(): Promise<SnapshotManifest | null>;
  readObject(key: string): Promise<ObjectStoreEntry | null>;
}

export type SnapshotSource = SnapshotReadService;

export const SNAPSHOT_KINDS = ["works", "points", "aliases", "series", "provenance", "media"] as const satisfies readonly ExportKind[];
const MANIFEST_KEYS = ["snapshotId", "sourceRunId", "createdAt", "schemaVersion", "compatibility", "counts", "objects"];

interface PublicObject extends ManifestObject {
  kind: ExportKind;
}

export interface PublicManifest extends SnapshotManifest {
  objects: readonly PublicObject[];
}

function isSnapshotId(value: unknown): value is string {
  return typeof value === "string" && /^snap-[A-Za-z0-9_-]+$/.test(value);
}

function compatible(value: unknown): boolean {
  return hasExactKeys(value, ["min", "max"]) && value.min === COMPATIBILITY.min && value.max === COMPATIBILITY.max;
}

function validCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function validCounts(value: unknown): boolean {
  return hasExactKeys(value, SNAPSHOT_KINDS) && Object.values(value).every(validCount);
}

function validObject(value: unknown, prefix: string): value is PublicObject {
  if (!hasExactKeys(value, ["kind", "key", "hash", "sizeBytes"])) return false;
  const kind = SNAPSHOT_KINDS.find((name) => name === value.kind);
  return kind !== undefined && value.key === exportObjectKey(prefix, kind)
    && typeof value.hash === "string" && /^[a-f0-9]{64}$/.test(value.hash)
    && validCount(value.sizeBytes) && value.sizeBytes > 0;
}

function validObjects(value: unknown, snapshotId: string): boolean {
  if (!Array.isArray(value) || value.length !== SNAPSHOT_KINDS.length) return false;
  const prefix = dataPrefix(snapshotId);
  const seen = new Set<ExportKind>();
  for (const object of value) {
    if (!validObject(object, prefix) || seen.has(object.kind)) return false;
    seen.add(object.kind);
  }
  return true;
}

function isPublicManifest(value: unknown): value is PublicManifest {
  return hasExactKeys(value, MANIFEST_KEYS) && isSnapshotId(value.snapshotId)
    && nonblank(value.sourceRunId) && isUtcTimestamp(value.createdAt)
    && value.schemaVersion === MANIFEST_SCHEMA_VERSION && compatible(value.compatibility)
    && validCounts(value.counts) && validObjects(value.objects, value.snapshotId);
}

/** Check the whole allowlist before following even one key, on either side of RPC. */
export function publicManifest(value: unknown): PublicManifest | null {
  return isPublicManifest(value) ? value : null;
}

async function activeManifest(store: ObjectStore): Promise<PublicManifest | null> {
  try {
    const { current } = await readPointer(store);
    if (!isSnapshotId(current)) return null;
    const manifest = publicManifest(await readManifest(store, current));
    return manifest?.snapshotId === current ? manifest : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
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
