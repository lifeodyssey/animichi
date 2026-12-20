/**
 * Browser GuestStorePort over IndexedDB: one draft slot and the ordered
 * offline check-in outbox. Outbox mutations run read-modify-write inside ONE
 * readwrite transaction, so another tab's concurrent append or drop cannot be
 * clobbered by a stale snapshot; each adapter's writes are also serialized.
 */

import type {
  GuestDraftRecord,
  GuestStorePort,
  GuestStoreWriteOptions,
  OfflineCheckInEntry,
} from "../ports";
import { draftAbortError } from "./abort";

const DB_NAME = "animichi-guest-v2";
const DB_VERSION = 1;
const DRAFT_STORE = "drafts";
const OUTBOX_STORE = "outbox";
const DRAFT_KEY = "current";
const OUTBOX_KEY = "outbox";

export interface IndexedDbGuestStoreOptions {
  readonly indexedDB?: IDBFactory;
}

/** Create a browser store over the given (or global) IndexedDB factory. */
export function createIndexedDbGuestStore(options: IndexedDbGuestStoreOptions = {}): GuestStorePort {
  return new IndexedDbGuestStore(options.indexedDB);
}

class IndexedDbGuestStore implements GuestStorePort {
  private dbPromise: Promise<IDBDatabase> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly factory: IDBFactory | undefined;

  constructor(factory: IDBFactory | undefined) {
    this.factory = factory;
  }

  readDraft(): Promise<GuestDraftRecord | undefined> {
    return this.serial(async () => parseDraft(await readValue(await this.db(), DRAFT_STORE, DRAFT_KEY)));
  }

  writeDraft(record: GuestDraftRecord, options: GuestStoreWriteOptions = {}): Promise<void> {
    const signal = options.signal;
    if (signal?.aborted) return Promise.reject(draftAbortError());
    return this.serial(async () => {
      if (signal?.aborted) throw draftAbortError();
      const db = await this.db();
      await writeValue(db, DRAFT_STORE, DRAFT_KEY, cloneDraft(record), signal);
    });
  }

  clearDraft(): Promise<void> {
    return this.serial(async () => deleteValue(await this.db(), DRAFT_STORE, DRAFT_KEY));
  }

  appendCheckIn(entry: OfflineCheckInEntry): Promise<void> {
    const cloned = cloneEntry(entry);
    return this.serial(async () => mutateOutbox(await this.db(), (current) =>
      current.some((existing) => existing.entryId === cloned.entryId) ? current : [...current, cloned]));
  }

  readCheckInOutbox(): Promise<readonly OfflineCheckInEntry[]> {
    return this.serial(async () => parseOutbox(await readValue(await this.db(), OUTBOX_STORE, OUTBOX_KEY)));
  }

  dropCheckIns(entryIds: readonly string[]): Promise<void> {
    const dropped = new Set(entryIds);
    return this.serial(async () => mutateOutbox(await this.db(), (current) =>
      current.filter((entry) => !dropped.has(entry.entryId))));
  }

  private db(): Promise<IDBDatabase> {
    this.dbPromise ??= openGuestDb(this.factory);
    return this.dbPromise;
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }
}

interface OutboxMutationState {
  failure: unknown;
}

type OutboxUpdate = (current: readonly OfflineCheckInEntry[]) => readonly OfflineCheckInEntry[];

function mutateOutbox(db: IDBDatabase, update: OutboxUpdate): Promise<void> {
  return new Promise((resolve, reject) => { mutateOutboxTx(db, update, resolve, reject); });
}

function mutateOutboxTx(db: IDBDatabase, update: OutboxUpdate, resolve: () => void, reject: (error: Error) => void): void {
  const tx = db.transaction(OUTBOX_STORE, "readwrite");
  const state: OutboxMutationState = { failure: undefined };
  bindOutboxTx(tx, state, resolve, reject);
  startOutboxRead(tx, update, state);
}

function bindOutboxTx(
  tx: IDBTransaction,
  state: OutboxMutationState,
  resolve: () => void,
  reject: (error: Error) => void,
): void {
  tx.oncomplete = () => { if (state.failure === undefined) resolve(); else reject(asError(state.failure)); };
  tx.onabort = () => { reject(asError(state.failure ?? tx.error ?? new Error("IndexedDB transaction aborted"))); };
  tx.onerror = () => { reject(asError(state.failure ?? tx.error ?? new Error("IndexedDB transaction failed"))); };
}

function startOutboxRead(tx: IDBTransaction, update: OutboxUpdate, state: OutboxMutationState): void {
  const store = tx.objectStore(OUTBOX_STORE);
  const read = store.get(OUTBOX_KEY);
  read.onsuccess = () => { applyOutboxUpdate(tx, store, read, update, state); };
  read.onerror = () => { failOutbox(tx, state, read.error ?? new Error("IndexedDB request failed")); };
}

function applyOutboxUpdate(
  tx: IDBTransaction, store: IDBObjectStore, read: IDBRequest<unknown>, update: OutboxUpdate, state: OutboxMutationState,
): void {
  try {
    store.put(update(parseOutbox(read.result)), OUTBOX_KEY);
  } catch (error) {
    failOutbox(tx, state, error);
  }
}

function failOutbox(tx: IDBTransaction, state: OutboxMutationState, error: unknown): void {
  state.failure = error;
  abortTransaction(tx);
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

function openGuestDb(factory: IDBFactory | undefined): Promise<IDBDatabase> {
  const source = factory ?? globalFactory();
  if (source === undefined) return Promise.reject(new Error("IndexedDB is unavailable"));
  return new Promise((resolve, reject) => {
    const request = source.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => { createStores(request.result); };
    request.onsuccess = () => { resolve(request.result); };
    request.onerror = () => { reject(request.error ?? new Error("IndexedDB open failed")); };
  });
}

function globalFactory(): IDBFactory | undefined {
  return typeof indexedDB === "undefined" ? undefined : indexedDB;
}

function createStores(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains(DRAFT_STORE)) db.createObjectStore(DRAFT_STORE);
  if (!db.objectStoreNames.contains(OUTBOX_STORE)) db.createObjectStore(OUTBOX_STORE);
}

async function readValue(db: IDBDatabase, storeName: string, key: string): Promise<unknown> {
  const tx = db.transaction(storeName, "readonly");
  const done = transactionComplete(tx);
  const result = await requestResult(tx.objectStore(storeName).get(key));
  await done;
  return result;
}

async function writeValue(db: IDBDatabase, storeName: string, key: string, value: unknown, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw draftAbortError();
  const tx = db.transaction(storeName, "readwrite");
  const detach = abortOnSignal(tx, signal);
  try {
    await putValue(tx, storeName, key, value, signal, transactionComplete(tx));
  } finally {
    detach();
  }
}

function abortOnSignal(tx: IDBTransaction, signal: AbortSignal | undefined): () => void {
  const onAbort = (): void => { abortTransaction(tx); };
  signal?.addEventListener("abort", onAbort, { once: true });
  return () => { signal?.removeEventListener("abort", onAbort); };
}

async function putValue(tx: IDBTransaction, storeName: string, key: string, value: unknown, signal: AbortSignal | undefined, done: Promise<void>): Promise<void> {
  try {
    putDraftValue(tx, storeName, key, value, signal);
    await done;
  } catch (error) {
    abortTransaction(tx);
    throw signal?.aborted ? draftAbortError() : error;
  }
}

function putDraftValue(tx: IDBTransaction, storeName: string, key: string, value: unknown, signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw draftAbortError();
  tx.objectStore(storeName).put(value, key);
}

function abortTransaction(tx: IDBTransaction): void {
  try {
    tx.abort();
  } catch {
    return;
  }
}

async function deleteValue(db: IDBDatabase, storeName: string, key: string): Promise<void> {
  const tx = db.transaction(storeName, "readwrite");
  const done = transactionComplete(tx);
  tx.objectStore(storeName).delete(key);
  await done;
}

function requestResult(request: IDBRequest<unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => { resolve(request.result); };
    request.onerror = () => { reject(request.error ?? new Error("IndexedDB request failed")); };
  });
}

function transactionComplete(tx: IDBTransaction): Promise<void> {
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => { resolve(); };
    tx.onabort = () => { reject(tx.error ?? new Error("IndexedDB transaction aborted")); };
    tx.onerror = () => { reject(tx.error ?? new Error("IndexedDB transaction failed")); };
  });
  void done.catch(() => undefined);
  return done;
}

function parseDraft(value: unknown): GuestDraftRecord | undefined {
  if (!isRecord(value)) return undefined;
  const { draftId, createdAt, pointIds, clustersJson } = value;
  if (typeof draftId !== "string" || typeof createdAt !== "string" || typeof clustersJson !== "string") return undefined;
  if (!Array.isArray(pointIds) || !pointIds.every((id): id is string => typeof id === "string")) return undefined;
  return { draftId, createdAt, pointIds, clustersJson };
}

function parseOutbox(value: unknown): OfflineCheckInEntry[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isEntry).map(cloneEntry);
}

function isEntry(value: unknown): value is OfflineCheckInEntry {
  if (!isRecord(value)) return false;
  return typeof value.entryId === "string" && typeof value.pointId === "string" && typeof value.checkedInAt === "string"
    && optionalString(value.photoKey) && optionalString(value.note);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function optionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function cloneDraft(record: GuestDraftRecord): GuestDraftRecord {
  return { draftId: record.draftId, createdAt: record.createdAt, pointIds: [...record.pointIds], clustersJson: record.clustersJson };
}

function cloneEntry(entry: OfflineCheckInEntry): OfflineCheckInEntry {
  return { entryId: entry.entryId, pointId: entry.pointId, checkedInAt: entry.checkedInAt, photoKey: entry.photoKey, note: entry.note };
}
