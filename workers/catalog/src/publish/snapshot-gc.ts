/**
 * Snapshot object garbage collection (issue #1012, AC4/AC6).
 *
 * Keeps the pointer-referenced snapshots — the active one (N) and its
 * predecessor (N-1) — and deletes every other key under the snapshots
 * namespace. Two publication races make a single pre-list pointer read unsafe
 * (the publish/GC composition runs across Cloudflare Workers requests, where
 * no process-local lock spans both writers), so a pass defends three times:
 *
 * 1. the pointer is read again AFTER the listing, and both reads' current and
 *    previous are retained together — a version that activates while this pass
 *    is listing survives on the post-list read even though the pre-list read
 *    never saw it;
 * 2. unreferenced prefixes younger than GC_UNREFERENCED_GRACE_MS are never
 *    deleted — a publish stages its candidate objects before flipping the
 *    pointer, and that in-flight version must survive a pass that runs inside
 *    the staging window and legitimately sees it as garbage;
 * 3. before deleting ANY key of a candidate prefix this pass advances the
 *    pointer's recycle fence (`gcBeforeMs`) past that prefix's upload times in
 *    the SAME compare-and-set that re-verifies it is still unreferenced. A
 *    publish refuses to activate a prefix uploaded before the fence, so the two
 *    writers contend on one ETag: either GC wins the fence and the publish
 *    aborts, or the publish wins the pointer and the GC's CAS fails and it
 *    drops the prefix. R2 has no multi-object transaction, so the fence — not
 *    a time window between two reads — is what makes the ownership decision
 *    atomic.
 *
 * The live pointer object is always retained, and every key under a retained
 * snapshot prefix is never deleted. Staged-but-never-activated candidates are
 * swept once the grace window proves they are not an in-flight publish, so
 * abandoned attempts do not leak (AC6). The clock is a parameter, never slept
 * on: tests age uploads deterministically.
 */
import type { ObjectStore, ObjectStoreKey } from "./object-store";
import {
  POINTER_KEY, readPointer, readPointerWithEtag, withGcFence, writePointerIfMatch, type SnapshotPointer,
} from "./pointer";

/**
 * How long an unreferenced prefix stays protected after its upload: longer
 * than a publish's full stage-and-activate window, so an in-flight candidate
 * can never be swept, and short enough that abandoned candidates do not leak.
 */
export const GC_UNREFERENCED_GRACE_MS = 10 * 60 * 1000;

/** Bounded compare-and-set retries while claiming the recycle fence (a bounded loop cannot live-lock a GC pass). */
export const GC_FENCE_CAS_ATTEMPTS = 8;

/** The result of a GC pass over snapshot objects. */
export interface GcResult {
  deleted: number;
  retained: readonly string[];
}

/** One unreferenced snapshot prefix this pass may sweep: its keys and the newest upload among them. */
interface SweepCandidate {
  id: string;
  keys: readonly string[];
  maxUploadedMs: number;
}

/**
 * Keep the live pointer plus every key under the N and N-1 snapshot prefixes —
 * of BOTH the pre-list and the post-list pointer reads — sweeping only
 * unreferenced keys whose grace window has passed and whose prefix this pass
 * successfully claimed through the recycle fence.
 */
export async function gcSnapshots(store: ObjectStore, keep: number, nowMs: number = Date.now()): Promise<GcResult> {
  if (keep < 2) throw new Error("keep must be >= 2 (N and N-1)");
  const beforeList = await readPointer(store);
  const entries = await store.list("snapshots/");
  const afterList = await readPointer(store);
  const retainedIds = mergedRetainedIds(beforeList, afterList);
  const candidates = sweepCandidates(entries, retainedIds, nowMs);
  const deleted = await sweepClaimed(store, candidates, retainedIds);
  return { deleted, retained: [...retainedIds] };
}

/** The unreferenced prefixes whose EVERY key is past the grace window, grouped with their newest upload. */
function sweepCandidates(
  entries: readonly ObjectStoreKey[], retainedIds: ReadonlySet<string>, nowMs: number,
): readonly SweepCandidate[] {
  const groups = new Map<string, { keys: string[]; maxUploadedMs: number }>();
  for (const entry of entries) {
    const id = snapshotIdOf(entry.key);
    if (id === null || retainedIds.has(id)) continue;
    const group = groups.get(id) ?? { keys: [], maxUploadedMs: 0 };
    group.keys.push(entry.key);
    group.maxUploadedMs = Math.max(group.maxUploadedMs, entry.uploadedAt);
    groups.set(id, group);
  }
  return [...groups.entries()]
    .filter(([, group]) => !isWithinGrace(group.maxUploadedMs, nowMs))
    .map(([id, group]) => ({ id, keys: group.keys, maxUploadedMs: group.maxUploadedMs }));
}

/** Claim every candidate through the recycle fence, then delete exactly the claimed keys. */
async function sweepClaimed(
  store: ObjectStore, candidates: readonly SweepCandidate[], retainedIds: ReadonlySet<string>,
): Promise<number> {
  const claimed = await claimRecycleFence(store, candidates, retainedIds);
  let deleted = 0;
  for (const candidate of claimed) {
    for (const key of candidate.keys) {
      await store.delete(key);
      deleted += 1;
    }
  }
  return deleted;
}

/**
 * Advance the pointer's recycle fence past every candidate's newest upload, in
 * the same compare-and-set that re-verifies each candidate is STILL not the
 * pointer's current or previous. Resolves the candidates whose claim landed; an
 * exhausted CAS loop sweeps nothing (a leak the next pass collects, never a
 * deletion this pass cannot justify).
 */
async function claimRecycleFence(
  store: ObjectStore, candidates: readonly SweepCandidate[], retainedIds: ReadonlySet<string>,
): Promise<readonly SweepCandidate[]> {
  for (let attempt = 0; attempt < GC_FENCE_CAS_ATTEMPTS; attempt += 1) {
    const revision = await readPointerWithEtag(store);
    const orphans = candidates.filter((candidate) => !isReferenced(candidate.id, retainedIds, revision.pointer));
    if (orphans.length === 0) return [];
    const fence = withGcFence(revision.pointer, newestUploadOf(orphans) + 1);
    // A fence already past these uploads rejects any publish of them, so the claim needs no new ETag.
    if (fence.gcBeforeMs === revision.pointer.gcBeforeMs) return orphans;
    if (await writePointerIfMatch(store, fence, revision.etag)) return orphans;
  }
  console.error(`[snapshot] GC lost ${String(GC_FENCE_CAS_ATTEMPTS)} fence races; sweeping nothing this pass`);
  return [];
}

/** The newest upload among the candidates — the instant the fence must pass. */
function newestUploadOf(candidates: readonly SweepCandidate[]): number {
  return Math.max(...candidates.map((candidate) => candidate.maxUploadedMs));
}

/** A candidate is a live orphan only when no pointer read or retained set references it. */
function isReferenced(id: string, retainedIds: ReadonlySet<string>, pointer: SnapshotPointer): boolean {
  return retainedIds.has(id) || pointer.current === id || pointer.previous === id;
}

/** The snapshot id a key lives under, or null for the pointer object and stray root keys. */
function snapshotIdOf(key: string): string | null {
  if (key === POINTER_KEY || !key.startsWith("snapshots/")) return null;
  const rest = key.slice("snapshots/".length);
  const separator = rest.indexOf("/");
  return separator > 0 ? rest.slice(0, separator) : null;
}

/** The retained ids of BOTH pointer reads: a version that activates mid-pass is protected too. */
function mergedRetainedIds(before: SnapshotPointer, after: SnapshotPointer): ReadonlySet<string> {
  return new Set([...retainedIdsOf(before.current, before.previous), ...retainedIdsOf(after.current, after.previous)]);
}

/** An upload younger than the grace window may be an in-flight publish's staging — never sweep it. */
function isWithinGrace(uploadedAt: number, nowMs: number): boolean {
  return nowMs - uploadedAt < GC_UNREFERENCED_GRACE_MS;
}

/** The snapshot ids a pointer read retains: its current and its previous. */
function retainedIdsOf(current: string | null, previous: string | null): readonly string[] {
  return [current, previous].filter((id): id is string => id !== null);
}
