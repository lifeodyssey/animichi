/**
 * The atomic current/previous snapshot pointer (issue #1012, AC3/AC5).
 *
 * A published snapshot is activated by replacing a single small R2 object
 * (`snapshots/pointer.json`) in one PUT. Because R2 object writes are atomic
 * per key, a reader always observes either the whole previous pointer or the
 * whole new pointer — never a partial mix. Validation failure writes no pointer,
 * so the current snapshot is left unchanged (AC3). Rollback is a fresh atomic
 * pointer write that swaps current and previous (AC5).
 *
 * Two or more requests can race to replace the pointer, so the unconditional
 * helpers below are only for tests and first-time seeding: production flips
 * the pointer through the compare-and-set pair — readPointerWithEtag to load
 * the current pointer WITH its R2 etag, then writePointerIfMatch to replace it
 * only if that etag still identifies the same object. A lost race resolves
 * false and the caller re-reads and re-decides against the winner's pointer,
 * so the `previous` a winner records is always the genuinely-latest current.
 *
 * R2 cannot transact across objects, so the SAME pointer object carries two
 * more pieces of coordination state, and every writer of it (publish, rollback,
 * GC) must update them through the same compare-and-set:
 *
 * - `gcBeforeMs` is the recycle fence: GC advances it to one millisecond past
 *   a candidate's newest upload (`maxUploadedMs + 1`) before deleting any of
 *   that candidate's keys. A publish refuses a candidate whose upload time is
 *   strictly before the fence (`uploadedAt < gcBeforeMs`) and allows one at or
 *   after it (`>= gcBeforeMs`). Publish and GC thus contend on one ETag, which
 *   linearizes "who owns this prefix" into a single atomic decision instead of
 *   a time window between two reads.
 * - `recentTasks` is the bounded record of already-activated publish tasks
 *   ((sourceRunId, createdAt) -> snapshotId). A retried task re-reads it on
 *   every CAS retry, so an intervening publish of a different task cannot make
 *   the retry forget that it already activated a version.
 *
 * Both fields are optional on disk: a pointer written before they existed parses
 * as an empty record set and a zero fence, so deployed legacy pointers stay
 * readable (and simply take their next CAS from the first writer).
 */
import type { ObjectStore, ObjectStoreEntry } from "./object-store";
import { arrayBufferToText, textToArrayBuffer } from "./bytes";

/** The stable R2 key hosting the atomic pointer object. */
export const POINTER_KEY = "snapshots/pointer.json";

/** How many activated publish tasks the pointer remembers (a sliding window of the most recent ones). */
export const MAX_RECENT_TASKS = 64;

/** One activated publish task: its identity plus the immutable version that activation produced. */
export interface SnapshotTaskRecord {
  sourceRunId: string;
  createdAt: string;
  snapshotId: string;
}

/** The identity of a publish task: the same run at the same creation time is the same task. */
export interface PublishTask {
  sourceRunId: string;
  createdAt: string;
}

/** The parsed pointer: which snapshot is current, which is its predecessor, and the GC/publish coordination state. */
export interface SnapshotPointer {
  current: string | null;
  previous: string | null;
  /**
   * The recycle fence, in R2 server upload milliseconds: GC writes `newestUploadedMs + 1` for the
   * candidates it claims, so a publish refuses every upload strictly before this instant
   * (`uploadedAt < gcBeforeMs`) and allows one at or after it (`>= gcBeforeMs`).
   * Zero means no GC pass has claimed anything yet.
   */
  gcBeforeMs: number;
  /** The most recently activated publish tasks, oldest first and bounded to {@link MAX_RECENT_TASKS}. */
  recentTasks: readonly SnapshotTaskRecord[];
}

function emptyPointer(): SnapshotPointer {
  return { current: null, previous: null, gcBeforeMs: 0, recentTasks: [] };
}

/** The pointer plus the etag that makes its replacement a compare-and-set. */
export interface PointerRevision {
  pointer: SnapshotPointer;
  /** The etag a pointer rewrite must match; null while the pointer key does not exist. */
  etag: string | null;
}

/** Read and parse the pointer object; an absent pointer means no snapshot yet. */
export async function readPointer(store: ObjectStore): Promise<SnapshotPointer> {
  const entry = await store.get(POINTER_KEY);
  if (entry === null) return emptyPointer();
  return parsePointer(arrayBufferToText(entry.body));
}

/** The pointer WITH its etag — the load side of the compare-and-set pair. */
export async function readPointerWithEtag(store: ObjectStore): Promise<PointerRevision> {
  const stored = await store.getWithEtag(POINTER_KEY);
  if (stored === null) return { pointer: emptyPointer(), etag: null };
  return { pointer: parsePointer(arrayBufferToText(stored.entry.body)), etag: stored.etag };
}

/** Atomically write the pointer object (the whole coordination state in one PUT). */
export async function writePointer(store: ObjectStore, pointer: SnapshotPointer): Promise<void> {
  await store.put(POINTER_KEY, pointerBody(pointer));
}

/**
 * The store side of the compare-and-set pair: replace the pointer only when
 * etag still identifies the stored pointer object (null etag = create-only).
 * Resolves false when the precondition failed — another writer won the race.
 */
export async function writePointerIfMatch(
  store: ObjectStore, pointer: SnapshotPointer, etag: string | null,
): Promise<boolean> {
  return store.putIfMatch(POINTER_KEY, pointerBody(pointer), etag);
}

/** The pointer with an activated task recorded; the newest record wins and the window stays bounded. */
export function withTaskRecord(pointer: SnapshotPointer, record: SnapshotTaskRecord): SnapshotPointer {
  const others = pointer.recentTasks.filter((task) => !sameTask(task, record));
  return { ...pointer, recentTasks: [...others, record].slice(-MAX_RECENT_TASKS) };
}

/** The snapshot id this task already activated, from the pointer's task window; null when the window has no record of it. */
export function recordedSnapshotId(pointer: SnapshotPointer, task: PublishTask): string | null {
  const record = pointer.recentTasks.find((entry) => sameTask(entry, task));
  return record?.snapshotId ?? null;
}

/** The pointer with the recycle fence advanced (never lowered) to claim prefixes uploaded up to that instant. */
export function withGcFence(pointer: SnapshotPointer, gcBeforeMs: number): SnapshotPointer {
  return { ...pointer, gcBeforeMs: Math.max(pointer.gcBeforeMs, gcBeforeMs) };
}

/** Whether a candidate uploaded at this instant is still activatable: refused below the fence, allowed at or above it. */
export function isActivatable(pointer: SnapshotPointer, candidateUploadedMs: number): boolean {
  return candidateUploadedMs >= pointer.gcBeforeMs;
}

function sameTask(left: PublishTask, right: PublishTask): boolean {
  return left.sourceRunId === right.sourceRunId && left.createdAt === right.createdAt;
}

/** The pointer object's stored bytes. */
function pointerBody(pointer: SnapshotPointer): ObjectStoreEntry {
  return { body: textToArrayBuffer(JSON.stringify(pointer)), contentType: "application/json" };
}

/** Parse a pointer object's JSON into the typed pointer; absent optional fields read as empty/defaults. */
export function parsePointer(json: string): SnapshotPointer {
  const value = JSON.parse(json) as Record<string, unknown>;
  return {
    current: nullableString(value.current),
    previous: nullableString(value.previous),
    gcBeforeMs: nonNegativeNumber(value.gcBeforeMs),
    recentTasks: taskRecords(value.recentTasks),
  };
}

/** The task records a stored pointer carries, ignoring malformed entries and keeping the newest window. */
function taskRecords(value: unknown): readonly SnapshotTaskRecord[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isTaskRecord).slice(-MAX_RECENT_TASKS);
}

function isTaskRecord(value: unknown): value is SnapshotTaskRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return isNonEmptyString(record.sourceRunId) && isNonEmptyString(record.createdAt) && isNonEmptyString(record.snapshotId);
}

function isNonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value.length > 0;
}

function nullableString(value: unknown): string | null {
  return isNonEmptyString(value) ? (value as string) : null;
}

function nonNegativeNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * The immutable id of one publish attempt's snapshot: the source run id plus a
 * per-attempt nonce. The nonce is what makes every activated snapshot an
 * immutable version of its own: a run id is the UTC date (dailyRunKey), so a
 * same-day re-run would otherwise reuse the bare id and overwrite the live
 * objects in place — corrupting the snapshot the current pointer references
 * and collapsing the previous chain onto itself.
 */
export function snapshotIdFor(runId: string, nonce: string): string {
  return "snap-" + runId + "-" + nonce;
}
