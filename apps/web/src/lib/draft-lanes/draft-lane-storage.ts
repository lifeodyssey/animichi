/**
 * The rotated v2 draft lanes, persisted across reloads. A reload remounts
 * the whole gateway, so the in-memory rotation map dies with it — yet the
 * draft itself lives server-side on the ROTATED lane, and reopening the
 * canonical lane after expiry replays nothing. `localStorage` keeps the
 * one mapping the fresh gateway needs. Every access is throw-safe: private
 * browsing, a full quota, and SSR (no `localStorage` global at all) must
 * degrade to memory-only behavior, never crash planning or rotation.
 */

/** At most this many `sessionId -> lane` mappings persist; the oldest
 * entries evict first so storage never grows unbounded. */
export const MAX_PERSISTED_DRAFT_LANES = 50;

export const DRAFT_LANES_STORAGE_KEY = "animichi:v2:draft-lanes";

export interface DraftLaneStore {
  read(sessionId: string): string | undefined;
  write(sessionId: string, lane: string): void;
}

interface RawEntry {
  readonly sessionId: string;
  readonly lane: string;
}

function parseEntries(raw: string | null): RawEntry[] {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry) => entryOf(entry));
  } catch {
    return [];
  }
}

function entryOf(entry: unknown): RawEntry[] {
  if (typeof entry !== "object" || entry === null) return [];
  const record = entry as Record<string, unknown>;
  if (typeof record.sessionId !== "string" || typeof record.lane !== "string") return [];
  return [{ sessionId: record.sessionId, lane: record.lane }];
}

function bounded(entries: readonly RawEntry[]): RawEntry[] {
  return entries.length <= MAX_PERSISTED_DRAFT_LANES ? [...entries] : entries.slice(-MAX_PERSISTED_DRAFT_LANES);
}

/* A lane rotation overwrites the session's previous mapping in place and
 * moves to the tail, so eviction ages by last write, not first sight. */
function upsert(entries: readonly RawEntry[], sessionId: string, lane: string): RawEntry[] {
  const kept = entries.filter((entry) => entry.sessionId !== sessionId);
  return bounded([...kept, { sessionId, lane }]);
}

function readSafe(storage: Storage): string | null {
  try {
    return storage.getItem(DRAFT_LANES_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeSafe(storage: Storage, entries: readonly RawEntry[]): void {
  try {
    storage.setItem(DRAFT_LANES_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    /* A full or forbidden store loses persistence, never the rotation itself. */
  }
}

/** The throw-safe store over an injected `Storage` seam. */
export function createDraftLaneStore(storage: Storage): DraftLaneStore {
  return {
    read: (sessionId) => parseEntries(readSafe(storage)).find((entry) => entry.sessionId === sessionId)?.lane,
    write: (sessionId, lane) => { writeSafe(storage, upsert(parseEntries(readSafe(storage)), sessionId, lane)); },
  };
}

/* Even READING `localStorage` can throw — a privacy-hardened browser
 * installs a throwing getter on the global — so the very lookup sits inside
 * the same discipline as every use of the store itself. */
function localStorageOrUndefined(): Storage | undefined {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage;
  } catch {
    return undefined;
  }
}

/** The browser's own store, or `undefined` where no `localStorage` exists —
 * SSR and locked-down contexts fall back to memory-only rotation. */
export function defaultDraftLaneStore(): DraftLaneStore | undefined {
  const storage = localStorageOrUndefined();
  return storage === undefined ? undefined : createDraftLaneStore(storage);
}
