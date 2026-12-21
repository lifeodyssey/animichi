/**
 * In-memory GuestStorePort adapter: deterministic draft + idempotent check-in
 * outbox for Vitest, Storybook and hostless shells.
 */

import type {
  GuestDraftRecord,
  GuestStorePort,
  GuestStoreWriteOptions,
  OfflineCheckInEntry,
} from "../ports";
import { draftAbortError } from "./abort";

/** The fake with an inspectable snapshot for tests and stories. */
export interface MemoryGuestStore extends GuestStorePort {
  inspect(): { readonly draft: GuestDraftRecord | undefined; readonly outbox: readonly OfflineCheckInEntry[] };
}

/** Create one isolated guest store. */
export function createMemoryGuestStore(
  initial: { readonly draft?: GuestDraftRecord; readonly outbox?: readonly OfflineCheckInEntry[] } = {},
): MemoryGuestStore {
  return new MemoryGuestStoreImpl(initial);
}

class MemoryGuestStoreImpl implements MemoryGuestStore {
  private draft: GuestDraftRecord | undefined;
  private readonly outbox = new Map<string, OfflineCheckInEntry>();

  constructor(initial: { readonly draft?: GuestDraftRecord; readonly outbox?: readonly OfflineCheckInEntry[] }) {
    this.draft = initial.draft === undefined ? undefined : cloneDraft(initial.draft);
    for (const entry of initial.outbox ?? []) this.outbox.set(entry.entryId, cloneEntry(entry));
  }

  readDraft(): Promise<GuestDraftRecord | undefined> {
    return Promise.resolve(this.draft === undefined ? undefined : cloneDraft(this.draft));
  }

  writeDraft(record: GuestDraftRecord, options: GuestStoreWriteOptions = {}): Promise<void> {
    if (options.signal?.aborted) return Promise.reject(draftAbortError());
    this.draft = cloneDraft(record);
    return Promise.resolve();
  }

  clearDraft(): Promise<void> {
    this.draft = undefined;
    return Promise.resolve();
  }

  appendCheckIn(entry: OfflineCheckInEntry): Promise<void> {
    appendEntry(this.outbox, entry);
    return Promise.resolve();
  }

  readCheckInOutbox(): Promise<readonly OfflineCheckInEntry[]> {
    return Promise.resolve([...this.outbox.values()].map(cloneEntry));
  }

  dropCheckIns(entryIds: readonly string[]): Promise<void> {
    dropEntries(this.outbox, entryIds);
    return Promise.resolve();
  }

  inspect(): { readonly draft: GuestDraftRecord | undefined; readonly outbox: readonly OfflineCheckInEntry[] } {
    return { draft: this.draft === undefined ? undefined : cloneDraft(this.draft), outbox: [...this.outbox.values()].map(cloneEntry) };
  }
}

function appendEntry(outbox: Map<string, OfflineCheckInEntry>, entry: OfflineCheckInEntry): void {
  if (!outbox.has(entry.entryId)) outbox.set(entry.entryId, cloneEntry(entry));
}

function dropEntries(outbox: Map<string, OfflineCheckInEntry>, entryIds: readonly string[]): void {
  for (const entryId of entryIds) outbox.delete(entryId);
}

function cloneDraft(record: GuestDraftRecord): GuestDraftRecord {
  return { draftId: record.draftId, createdAt: record.createdAt, pointIds: [...record.pointIds], clustersJson: record.clustersJson };
}

function cloneEntry(entry: OfflineCheckInEntry): OfflineCheckInEntry {
  return {
    entryId: entry.entryId, pointId: entry.pointId, checkedInAt: entry.checkedInAt, photoKey: entry.photoKey, note: entry.note,
    ...(entry.routeId === undefined ? {} : { routeId: entry.routeId }),
  };
}
