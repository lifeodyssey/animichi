import { createMemoryGuestStore, type MemoryGuestStore } from "../../../src/platform/guest-store/memory";
import { draftAbortError } from "../../../src/platform/guest-store/abort";
import type {
  GuestDraftRecord,
  GuestStorePort,
  GuestStoreWriteOptions,
  OfflineCheckInEntry,
} from "../../../src/platform/ports";

export interface PendingDraftWrite {
  readonly record: GuestDraftRecord;
  readonly signal: AbortSignal | undefined;
  settle(): void;
}

export interface PendingGuestStore {
  readonly store: GuestStorePort;
  readonly pending: PendingDraftWrite[];
  readonly commits: GuestDraftRecord[];
}

export interface PendingGuestStoreOptions {
  /** Reject at the abort event instead of waiting for the deferred settlement. */
  readonly rejectOnAbort?: boolean;
}

/** A GuestStore whose draft writes stay gated until the test settles them. */
export function createPendingGuestStore(options: PendingGuestStoreOptions = {}): PendingGuestStore {
  const pending: PendingDraftWrite[] = [];
  const commits: GuestDraftRecord[] = [];
  const base = createMemoryGuestStore();
  const store: GuestStorePort = {
    readDraft: () => base.readDraft(),
    clearDraft: () => base.clearDraft(),
    appendCheckIn: (entry: OfflineCheckInEntry) => base.appendCheckIn(entry),
    readCheckInOutbox: () => base.readCheckInOutbox(),
    dropCheckIns: (entryIds) => base.dropCheckIns(entryIds),
    writeDraft: (record: GuestDraftRecord, writeOptions: GuestStoreWriteOptions = {}) =>
      gateWrite(pending, commits, base, record, writeOptions.signal, options.rejectOnAbort === true),
  };
  return { store, pending, commits };
}

function gateWrite(
  pending: PendingDraftWrite[],
  commits: GuestDraftRecord[],
  base: MemoryGuestStore,
  record: GuestDraftRecord,
  signal: AbortSignal | undefined,
  rejectOnAbort: boolean,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const abort = (): void => {
      if (settled) return;
      settled = true;
      reject(draftAbortError());
    };
    if (rejectOnAbort) signal?.addEventListener("abort", abort, { once: true });
    pending.push({
      record,
      signal,
      settle: () => {
        if (settled) return;
        signal?.removeEventListener("abort", abort);
        if (signal?.aborted) { abort(); return; }
        settled = true;
        commits.push(record);
        void base.writeDraft(record);
        resolve();
      },
    });
  });
}

/** Dispose, settle every gated write, and return any unhandled rejections observed. */
export async function disposeAndSettle(gated: PendingGuestStore, dispose: () => void): Promise<unknown[]> {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown): void => { unhandled.push(reason); };
  process.on("unhandledRejection", onUnhandled);
  try {
    dispose();
    for (const write of gated.pending) write.settle();
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
    await new Promise((resolve) => { setTimeout(resolve, 0); });
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
  return unhandled;
}
