/**
 * Snapshot activation over the atomic pointer (issue #1012, AC3/AC5).
 *
 * `activateCandidate` stages one immutable prefix and then contends for the
 * pointer by compare-and-set. Three outcome classes are kept strictly apart:
 *
 * - a step BEFORE the pointer write failed: this attempt is definitely
 *   un-activated, so exactly its own nonce-unique keys are swept;
 * - the pointer write answered `false`: the compare-and-set did not land, so
 *   this attempt owns nothing and its staging is swept only once the retry loop
 *   gives up (the winner's replay path sweeps it earlier);
 * - the pointer write THREW: the activation's outcome is genuinely unknown.
 *   The put may have landed and only its receipt been lost, and a re-read can
 *   only say what the pointer says NOW — a concurrent publish or rollback can
 *   move this attempt's version out of `current` without meaning it never
 *   activated. Nothing is deleted on this path; the prefix belongs to GC, whose
 *   recycle fence and grace window are the only safe reclaimer.
 *
 * Before every flip the attempt also re-reads the pointer's recycle fence: a
 * candidate uploaded strictly before it has been claimed by GC, so activation
 * is refused and this attempt's staging swept. Because GC advances the fence and
 * publish activates through the SAME ETag compare-and-set, exactly one of the
 * two wins — the "GC deletes a just-activated version" window is gone.
 */
import type { CandidateExport } from "./candidate-export";
import type { SnapshotManifest } from "./manifest";
import type { ObjectStore } from "./object-store";
import {
  isActivatable, readPointer, readPointerWithEtag, recordedSnapshotId, withTaskRecord,
  writePointerIfMatch, type SnapshotPointer,
} from "./pointer";
import {
  deleteKeys, manifestKey, readManifest, snapshotPrefix, stageCandidate, verifiedEarliestUploadedMs,
} from "./snapshot-store";

/** Inputs for publishing a snapshot from one source run. */
export interface PublishInput {
  sourceRunId: string;
  createdAt: string;
}

/** The outcome of a publish attempt: `invalid` = validator's reason, `stagingFailed` = a staging/activation error, `expired` = the version may not be activated. */
export type PublishResult =
  | { status: "published"; snapshot: SnapshotManifest; replayed: boolean }
  | { status: "invalid"; reason: string }
  | { status: "stagingFailed"; reason: string }
  | { status: "expired"; reason: string };

/** Bounded compare-and-set retries before a pointer flip gives up (a bounded loop cannot live-lock a request). */
export const MAX_POINTER_CAS_ATTEMPTS = 8;

/** Stage the candidate prefix, then win the pointer or report why this attempt must not activate. */
export async function activateCandidate(
  store: ObjectStore, candidate: CandidateExport, manifest: SnapshotManifest, input: PublishInput,
): Promise<PublishResult> {
  const attemptKeys = [...candidate.objects.map((object) => object.key), manifestKey(manifest.snapshotId)];
  try {
    await stageCandidate(store, candidate, manifest);
    const uploadedMs = await stagedEarliestUploadedMs(store, manifest, attemptKeys);
    return await winPointer(store, manifest, attemptKeys, input, uploadedMs);
  } catch (error) {
    return stagingFailed(store, manifest.snapshotId, attemptKeys, error);
  }
}

/** Verify every expected key survived staging and return their earliest upload; missing keys abort activation. */
async function stagedEarliestUploadedMs(
  store: ObjectStore, manifest: SnapshotManifest, attemptKeys: readonly string[],
): Promise<number> {
  const uploadedMs = await verifiedEarliestUploadedMs(store, snapshotPrefix(manifest.snapshotId), attemptKeys);
  if (uploadedMs === null) throw new Error(`staged snapshot ${manifest.snapshotId} is missing expected keys`);
  return uploadedMs;
}

/**
 * The outcome of a publish task that already activated — from the pointer's
 * bounded task window OR from the manifests its current/previous still carry.
 * A recorded task whose version GC has recycled resolves `expired`: the task
 * ran, but its manifest is gone, and re-activating a second version of it would
 * overwrite the newer publish that pushed it out.
 */
export async function replayOutcome(
  store: ObjectStore, pointer: SnapshotPointer, input: PublishInput,
): Promise<PublishResult | null> {
  const recordedId = recordedSnapshotId(pointer, input);
  for (const snapshotId of replayCandidateIds(pointer, recordedId)) {
    const manifest = await readManifest(store, snapshotId);
    if (manifest !== null && isTaskOf(manifest, input)) return published(manifest, true);
  }
  if (recordedId === null) return null;
  return expired(`publish task ${input.sourceRunId}@${input.createdAt} already activated ${recordedId}, whose manifest has been recycled`);
}

/** The version ids a replay check reads: the recorded activation plus the two the pointer still references. */
function replayCandidateIds(pointer: SnapshotPointer, recordedId: string | null): readonly string[] {
  return [...new Set([pointer.current, pointer.previous, recordedId].filter((id): id is string => id !== null))];
}

/** Whether a manifest is the activation of exactly this publish task. */
function isTaskOf(manifest: SnapshotManifest, input: PublishInput): boolean {
  return manifest.sourceRunId === input.sourceRunId && manifest.createdAt === input.createdAt;
}

/** Win the pointer by compare-and-set, re-reading between lost races; sweep this attempt's staging only once it can no longer be referenced. */
async function winPointer(
  store: ObjectStore, manifest: SnapshotManifest, attemptKeys: readonly string[], input: PublishInput,
  candidateUploadedMs: number,
): Promise<PublishResult> {
  for (let attempt = 0; attempt < MAX_POINTER_CAS_ATTEMPTS; attempt += 1) {
    const revision = await readPointerWithEtag(store);
    const outcome = await attemptPointerFlip(store, revision, manifest, attemptKeys, input, candidateUploadedMs);
    if (outcome !== null) return outcome;
  }
  await deleteKeys(store, attemptKeys);
  return stagingFailedReason(`pointer contention: ${String(MAX_POINTER_CAS_ATTEMPTS)} lost races for ${manifest.snapshotId}`);
}

/** One compare-and-set attempt; null means the etag lost the race and the caller retries. */
async function attemptPointerFlip(
  store: ObjectStore, revision: { pointer: SnapshotPointer; etag: string | null }, manifest: SnapshotManifest,
  attemptKeys: readonly string[], input: PublishInput, candidateUploadedMs: number,
): Promise<PublishResult | null> {
  if (revision.pointer.current === manifest.snapshotId) return published(manifest);
  const replay = await replayOutcome(store, revision.pointer, input);
  if (replay !== null) return sweepAndReplay(store, replay, attemptKeys);
  if (!isActivatable(revision.pointer, candidateUploadedMs)) return sweptByGc(store, manifest, attemptKeys);
  return await flipPointer(store, revision, manifest, input);
}

/** Replace the pointer with the activation; a THROWN write leaves the outcome unknown, never a blind sweep. */
async function flipPointer(
  store: ObjectStore, revision: { pointer: SnapshotPointer; etag: string | null }, manifest: SnapshotManifest,
  input: PublishInput,
): Promise<PublishResult | null> {
  const activation = withTaskRecord(
    { ...revision.pointer, current: manifest.snapshotId, previous: revision.pointer.current },
    { ...input, snapshotId: manifest.snapshotId },
  );
  try {
    return (await writePointerIfMatch(store, activation, revision.etag)) ? published(manifest) : null;
  } catch (error) {
    return await unknownPointerState(store, manifest, error);
  }
}

/** A settled replay (or refused replay): this attempt's staging is a duplicate — sweep it and report the winner. */
async function sweepAndReplay(
  store: ObjectStore, replay: PublishResult, attemptKeys: readonly string[],
): Promise<PublishResult> {
  await deleteKeys(store, attemptKeys);
  return replay;
}

/** GC claimed this prefix before the flip: refuse activation and sweep a staging GC has no reason to keep. */
async function sweptByGc(
  store: ObjectStore, manifest: SnapshotManifest, attemptKeys: readonly string[],
): Promise<PublishResult> {
  await deleteKeys(store, attemptKeys);
  return expired(`snapshot ${manifest.snapshotId} was uploaded before GC's recycle fence; activation refused`);
}

/**
 * The pointer flip threw AFTER staging: never blind-delete this attempt's keys.
 * Pointer at this attempt → it IS the live current, report the committed
 * manifest; pointer elsewhere or unreadable → report the failure and leave the
 * prefix to GC's fence and grace window.
 */
async function unknownPointerState(
  store: ObjectStore, manifest: SnapshotManifest, error: unknown,
): Promise<PublishResult> {
  const reason = stagingFailedReason(`pointer flip failed for ${manifest.snapshotId}: ${String(error).slice(0, 200)}`);
  console.error(`[snapshot] ${reason.reason}`);
  const pointer = await readPointer(store).catch(() => null);
  if (pointer?.current !== manifest.snapshotId) return reason;
  const committed = await readManifest(store, manifest.snapshotId).catch(() => null);
  return committed === null ? reason : published(committed);
}

/** A staging step threw: log it, remove what this attempt staged, and report its error. */
async function stagingFailed(
  store: ObjectStore, snapshotId: string, staged: readonly string[], error: unknown,
): Promise<PublishResult> {
  const result = stagingFailedReason(String(error).slice(0, 200));
  console.error(`[snapshot] staging failed for ${snapshotId}: ${result.reason}`);
  await deleteKeys(store, staged);
  return result;
}

/** The published outcome as a value; `replayed` marks a task that activated nothing this attempt. */
export function published(snapshot: SnapshotManifest, replayed = false): PublishResult {
  return { status: "published", snapshot, replayed };
}

/** The refused outcome: the version this attempt built must never become `current`. */
export function expired(reason: string): PublishResult {
  return { status: "expired", reason };
}

/** The staging-failed outcome as a value, so callers log and branch on one shape. */
export function stagingFailedReason(reason: string): Extract<PublishResult, { status: "stagingFailed" }> {
  return { status: "stagingFailed", reason };
}
