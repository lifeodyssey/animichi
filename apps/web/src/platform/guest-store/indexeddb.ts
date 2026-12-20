/**
 * Browser GuestStorePort over IndexedDB: one draft slot and the ordered offline
 * 巡礼済 check-in outbox. Every write is serialized so a read-modify-write
 * outbox append cannot lose an entry; the outbox dedupes by entryId.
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
    return this.serial(async () => appendCheckIn(await this.db(), cloneEntry(entry)));
  }

  readCheckInOutbox(): Promise<readonly OfflineCheckInEntry[]> {
    return this.serial(async () => parseOutbox(await readValue(await this.db(), OUTBOX_STORE, OUTBOX_KEY)));
  }

  dropCheckIns(entryIds: readonly string[]): Promise<void> {
    return this.serial(async () => dropCheckIns(await this.db(), entryIds));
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

async function appendCheckIn(db: IDBDatabase, entry: OfflineCheckInEntry): Promise<void> {
  const current = parseOutbox(await readValue(db, OUTBOX_STORE, OUTBOX_KEY));
  if (current.some((existing) => existing.entryId === entry.entryId)) return;
  await writeValue(db, OUTBOX_STORE, OUTBOX_KEY, [...current, entry]);
}

async function dropCheckIns(db: IDBDatabase, entryIds: readonly string[]): Promise<void> {
  const current = parseOutbox(await readValue(db, OUTBOX_STORE, OUTBOX_KEY));
  const dropped = new Set(entryIds);
  await writeValue(db, OUTBOX_STORE, OUTBOX_KEY, current.filter((entry) => !dropped.has(entry.entryId)));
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
  const abortable = tx as IDBTransaction & { abort?: () => void };
  if (typeof abortable.abort !== "function") return;
  try {
    abortable.abort();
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
