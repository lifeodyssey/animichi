/**
 * Immutable catalog snapshot orchestration (issue #1012, AC3/AC5/AC6).
 *
 * publishSnapshot runs the export -> gate -> stage -> validate -> activate
 * pipeline over the Prisma plan seam for reads ({@link CatalogPrisma}) and the
 * ObjectStore seam for durable objects; the spot quality gate (X15 #285)
 * interposes between the row read and the candidate build, so the activated
 * snapshot only ever carries gated rows. Validation failure deletes NOTHING
 * (no objects are staged until activation), and every new version stages
 * under its own nonce-unique immutable prefix, so cleanup can never reach
 * objects a live pointer references.
 *
 * Activation is compare-and-set on the pointer (see pointer.ts and
 * snapshot-activation.ts): a concurrent publish can never be silently
 * overwritten, the `previous` the winner records is always the
 * genuinely-latest current, a pointer write whose receipt is lost is NEVER
 * answered by deleting the attempt's keys, GC and publish contend for the SAME
 * pointer ETag (so a version GC may reclaim can never be activated), and a
 * retry of a publish task replays only while its record remains in the
 * pointer's bounded recentTasks window or current/previous still identify its
 * version (see publishSnapshot). The `query` member is read ONLY by the
 * publish path: the reader and rollback below are store-only.
 */
import type { CatalogPrisma } from "../db/prisma";
import {
  candidateFromRows, exportObjectKey, readPublicRows, type CandidateExport, EXPORTED_TABLES,
} from "./candidate-export";
import { buildManifest, type SnapshotManifest } from "./manifest";
import { arrayBufferToText } from "./bytes";
import type { ObjectStore } from "./object-store";
import { POINTER_KEY, readPointer, readPointerWithEtag, snapshotIdFor, writePointerIfMatch } from "./pointer";
import {
  activateCandidate, replayOutcome, MAX_POINTER_CAS_ATTEMPTS, type PublishInput, type PublishResult,
} from "./snapshot-activation";
import { dataPrefix, readManifest } from "./snapshot-store";
import { spotCountsByWork, type WorkSpotCounts } from "./spot-count-drift";
import {
  consoleSpotQualityAlerts, gateSpotRows, type SpotQualityAlerts,
} from "./spot-quality-gate";
import { pruneMediaToPoints, pruneProvenanceToPoints, type MediaAssetRow, type PointScopedProvenanceRow } from "./export-prune";

/** Collaborators for publishing and reading snapshots. */
export interface SnapshotDeps {
  query: CatalogPrisma;
  store: ObjectStore;
  /** Quality-gate alert seam; defaults to the console observability. */
  alerts?: SpotQualityAlerts;
}

/** A validator's verdict on a snapshot candidate; a rejection always says why. */
export type ValidationVerdict = { valid: true } | { valid: false; reason: string };

/** Validation port; injected so a forced failure is testable (AC3). */
export type ValidatePort = (export_: CandidateExport) => Promise<ValidationVerdict>;

export type { PublishInput, PublishResult };
export { MAX_POINTER_CAS_ATTEMPTS };
export { readManifest };

/**
 * Publish an immutable snapshot: gate the export, validate, stage, then
 * atomically activate by compare-and-set. A retry of a publish TASK
 * (sourceRunId + createdAt, both from the completed run's own outcome) replays
 * its earlier activation only while the pointer's `recentTasks` window (at
 * most MAX_RECENT_TASKS = 64 records, FIFO eviction of the oldest) or the
 * current/previous manifests still identify that version. Only once the
 * task's record has been evicted from `recentTasks` (at most 64 records) AND
 * neither the `current` nor the `previous` manifest identifies the task is a
 * retry published as a fresh task; if the record is still in the window but
 * its manifests have been recycled by GC, the retry returns `expired`. The nonce in every
 * version's id is what keeps a same-day re-publish from overwriting a live
 * pointer's objects.
 */
export async function publishSnapshot(
  deps: SnapshotDeps, input: PublishInput, validate: ValidatePort = validateExport,
): Promise<PublishResult> {
  const alreadyRan = await replayOutcome(deps.store, await readPointer(deps.store), input);
  if (alreadyRan !== null) return alreadyRan;
  const snapshotId = snapshotIdFor(input.sourceRunId, crypto.randomUUID());
  const candidate = await gatedCandidate(deps, snapshotId);
  const verdict = await validate(candidate);
  if (!verdict.valid) return invalid(verdict.reason);
  const manifest = buildManifest(candidate, snapshotId, input.sourceRunId, input.createdAt);
  return activateCandidate(deps.store, candidate, manifest, input);
}

/**
 * The candidate export through the spot quality gate (X15 #285): only gated
 * rows are bundled — and the kinds that reference points are pruned to the
 * ids the gate kept (`./export-prune`), so a rejected or merged-away spot
 * leaves no dangling provenance or media reference in the activated snapshot.
 */
async function gatedCandidate(deps: SnapshotDeps, snapshotId: string): Promise<CandidateExport> {
  const rows = await readPublicRows(deps.query);
  const gated = gateSpotRows(
    rows.points, await publishedSpotCounts(deps.store), deps.alerts ?? consoleSpotQualityAlerts(),
  );
  const keptPointIds = new Set(gated.publishable.map((row) => row.id));
  return candidateFromRows({
    ...rows,
    points: gated.publishable,
    provenance: pruneProvenanceToPoints(rows.provenance as readonly PointScopedProvenanceRow[], keptPointIds),
    media: pruneMediaToPoints(rows.media as readonly MediaAssetRow[], keptPointIds),
  }, dataPrefix(snapshotId));
}

/** Per-work spot counts of the current snapshot — the drift baseline; empty before any snapshot exists. */
async function publishedSpotCounts(store: ObjectStore): Promise<WorkSpotCounts> {
  const pointer = await readPointer(store);
  if (pointer.current === null) return new Map<string, number>();
  const entry = await store.get(exportObjectKey(dataPrefix(pointer.current), "points"));
  if (entry === null) return new Map<string, number>();
  return spotCountsByWork(parsePublishedPoints(arrayBufferToText(entry.body)));
}

/** The published points object's rows, narrowed to the drift-count view at the boundary. */
function parsePublishedPoints(json: string): readonly { bangumiId: string | null }[] {
  return JSON.parse(json) as readonly { bangumiId: string | null }[];
}

/** Validation failure reports the validator's own reason and deletes NOTHING (nothing is staged yet). */
function invalid(reason: string): PublishResult {
  return { status: "invalid", reason };
}

/** The default candidate validation: allowlist + well-formed hashes (AC1/AC2). */
export function validateExport(export_: CandidateExport): Promise<ValidationVerdict> {
  for (const table of export_.exportedTables) {
    if (!(EXPORTED_TABLES as readonly string[]).includes(table)) {
      return Promise.resolve({ valid: false, reason: "exported non-public table: " + table });
    }
  }
  if (export_.objects.some((object) => object.hash.length === 0 || object.sizeBytes === 0)) {
    return Promise.resolve({ valid: false, reason: "candidate object missing hash or size" });
  }
  return Promise.resolve({ valid: true });
}

/** Read the complete current snapshot manifest, or null when none exists. */
export async function readCurrentSnapshot(deps: SnapshotDeps): Promise<SnapshotManifest | null> {
  const pointer = await readPointer(deps.store);
  if (pointer.current === null) return null;
  return readManifest(deps.store, pointer.current);
}

/**
 * Deliberately roll back the public reader to the previous snapshot (AC5), by
 * compare-and-set so a concurrent publish is never silently dropped. The new
 * pointer keeps the recycle fence and the task window (only the two version
 * slots swap). Returns null when there is nothing to roll back to; a pointer
 * that stays contested past MAX_POINTER_CAS_ATTEMPTS throws.
 */
export async function rollbackToPrevious(deps: SnapshotDeps): Promise<SnapshotManifest | null> {
  for (let attempt = 0; attempt < MAX_POINTER_CAS_ATTEMPTS; attempt += 1) {
    const revision = await readPointerWithEtag(deps.store);
    if (revision.pointer.current === null || revision.pointer.previous === null) return null;
    const swapped = { ...revision.pointer, current: revision.pointer.previous, previous: revision.pointer.current };
    if (await writePointerIfMatch(deps.store, swapped, revision.etag)) {
      return readManifest(deps.store, revision.pointer.previous);
    }
  }
  throw new Error(`rollbackToPrevious lost ${String(MAX_POINTER_CAS_ATTEMPTS)} pointer races`);
}

/** The stable snapshot-object key namespace; used by online GC scoping. */
export { POINTER_KEY };
