/**
 * Snapshot key layout and staged-object I/O (issue #1012, AC4/AC6).
 *
 * One published version lives under its own immutable, nonce-unique prefix:
 * six exported data objects plus one manifest. The prefix itself is the unit a
 * publish stages, a failed attempt sweeps, and GC reclaims, so the key layout
 * and the object reads that later decisions depend on live together here.
 */
import type { CandidateExport } from "./candidate-export";
import { arrayBufferToText, textToArrayBuffer } from "./bytes";
import { manifestJson, type SnapshotManifest } from "./manifest";
import type { ObjectStore } from "./object-store";

/** The immutable namespace of one snapshot version. */
export function snapshotPrefix(snapshotId: string): string {
  return "snapshots/" + snapshotId;
}

/** The namespace of one snapshot version's exported data objects. */
export function dataPrefix(snapshotId: string): string {
  return snapshotPrefix(snapshotId) + "/data";
}

/** The key of one snapshot version's manifest. */
export function manifestKey(snapshotId: string): string {
  return snapshotPrefix(snapshotId) + "/manifest.json";
}

/** Stage every exported object and the manifest under the attempt's immutable prefix. */
export async function stageCandidate(
  store: ObjectStore, candidate: CandidateExport, manifest: SnapshotManifest,
): Promise<void> {
  await stageObjects(store, candidate);
  await store.put(manifestKey(manifest.snapshotId), { body: textToArrayBuffer(manifestJson(manifest)), contentType: "application/json" });
}

/**
 * The earliest upload among the attempt's expected keys once EVERY expected key
 * is present under the prefix; null when any expected key is missing or has no
 * finite upload time. GC may delete keys of a stale staging prefix, so presence
 * must be checked by name, never inferred from whichever keys happen to survive.
 */
export async function verifiedEarliestUploadedMs(
  store: ObjectStore, prefix: string, attemptKeys: readonly string[],
): Promise<number | null> {
  const uploads = new Map((await store.list(prefix)).map((entry) => [entry.key, entry.uploadedAt]));
  const expected: number[] = [];
  for (const key of attemptKeys) {
    const uploadedAt = uploads.get(key);
    if (uploadedAt === undefined || !Number.isFinite(uploadedAt)) return null;
    expected.push(uploadedAt);
  }
  return Math.min(...expected);
}

/** Delete only the exact keys a failed activation attempt staged (never prior snapshots). */
export async function deleteKeys(store: ObjectStore, keys: readonly string[]): Promise<void> {
  for (const key of keys) await store.delete(key);
}

/** Read and parse a snapshot's immutable manifest by id. */
export async function readManifest(store: ObjectStore, snapshotId: string): Promise<SnapshotManifest | null> {
  const entry = await store.get(manifestKey(snapshotId));
  if (entry === null) return null;
  return JSON.parse(arrayBufferToText(entry.body)) as SnapshotManifest;
}

/** Stage every exported object under the attempt's immutable prefix. */
async function stageObjects(store: ObjectStore, export_: CandidateExport): Promise<void> {
  for (const object of export_.objects) {
    await store.put(object.key, { body: object.body, contentType: "application/json" });
  }
}
