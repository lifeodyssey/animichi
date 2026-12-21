/**
 * Offline mountain 巡礼済 check-in outbox: enqueue locally while disconnected
 * and replay idempotently on reconnect. Only entries the server accepted (or
 * already applied) are dropped; failed entries stay in the outbox for replay.
 * Replay order is insertion order within each device group.
 */

import {
  MAX_CHECK_IN_NOTE_CHARS,
  MAX_ITINERARY_POINTS,
  type CheckInOutboxBatchRequest,
  type CheckInOutboxEntry,
} from "@animichi/contract";
import type {
  CheckInOutboxSyncResult,
  GuestStorePort,
  OfflineCheckInEntry,
  WorkbenchGatewayPort,
} from "../../platform/ports";

export interface OutboxPorts {
  readonly workbench: WorkbenchGatewayPort;
  readonly guestStore: GuestStorePort;
}

/** Enqueue one offline check-in, validated at the boundary. */
export async function enqueueOfflineCheckIn(store: GuestStorePort, entry: OfflineCheckInEntry): Promise<void> {
  validateEntry(entry);
  await store.appendCheckIn(cloneEntry(entry));
}

/* The outbox is browser-wide while every entry is minted under ONE walk:
 * replaying walk A's stamp under the currently open walk B's device key
 * would upload it as B's and wipe it from the queue. Callers therefore pass
 * `belongs` — the entry predicate of the walk asking — and only entries it
 * owns leave the device this round; other walks' stamps stay queued,
 * untouched, until their own walk replays them. Without a predicate the
 * whole outbox replays, exactly as before scoping existed. */
export async function replayCheckInOutbox(
  ports: OutboxPorts,
  deviceId: string,
  signal?: AbortSignal,
  belongs?: (entry: OfflineCheckInEntry) => boolean,
): Promise<number> {
  const entries = dedupeEntries(await ports.guestStore.readCheckInOutbox()).filter((entry) => belongs?.(entry) ?? true);
  return flushEntries(ports, deviceId, entries, signal);
}

async function flushEntries(ports: OutboxPorts, deviceId: string, entries: readonly OfflineCheckInEntry[], signal?: AbortSignal): Promise<number> {
  let synced = 0;
  for (const chunk of chunksOf(entries, MAX_ITINERARY_POINTS)) {
    if (isAborted(signal)) return synced;
    synced += await flushChunk(ports, deviceId, chunk, signal);
  }
  return synced;
}

function validateEntry(entry: OfflineCheckInEntry): void {
  if (entry.entryId.length === 0 || entry.pointId.length === 0) throw new RangeError("check-in ids must not be empty");
  if (entry.note !== undefined && entry.note.length > MAX_CHECK_IN_NOTE_CHARS) throw new RangeError("check-in note is too long");
}

function cloneEntry(entry: OfflineCheckInEntry): OfflineCheckInEntry {
  return {
    entryId: entry.entryId, pointId: entry.pointId, checkedInAt: entry.checkedInAt, photoKey: entry.photoKey, note: entry.note,
    ...(entry.routeId === undefined ? {} : { routeId: entry.routeId }),
  };
}

function dedupeEntries(entries: readonly OfflineCheckInEntry[]): OfflineCheckInEntry[] {
  const byId = new Map<string, OfflineCheckInEntry>();
  for (const entry of entries) if (!byId.has(entry.entryId)) byId.set(entry.entryId, entry);
  return [...byId.values()];
}

function chunksOf(entries: readonly OfflineCheckInEntry[], size: number): OfflineCheckInEntry[][] {
  const chunks: OfflineCheckInEntry[][] = [];
  for (let index = 0; index < entries.length; index += size) chunks.push(entries.slice(index, index + size));
  return chunks;
}

async function flushChunk(ports: OutboxPorts, deviceId: string, chunk: readonly OfflineCheckInEntry[], signal?: AbortSignal): Promise<number> {
  if (isAborted(signal)) return 0;
  const batch: CheckInOutboxBatchRequest = { deviceId, entries: chunk.map(toWireEntry) };
  const answer = await ports.workbench.syncCheckInOutbox(batch, signal);
  if (isAborted(signal)) return 0;
  return await dropAcceptedCheckIns(ports, chunk, answer, signal);
}

async function dropAcceptedCheckIns(
  ports: OutboxPorts, chunk: readonly OfflineCheckInEntry[], answer: CheckInOutboxSyncResult, signal?: AbortSignal,
): Promise<number> {
  if (isAborted(signal)) return 0;
  const accepted = acceptedEntryIds(chunk, answer);
  if (accepted.length === 0) return 0;
  await ports.guestStore.dropCheckIns(accepted);
  return isAborted(signal) ? 0 : accepted.length;
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function acceptedEntryIds(chunk: readonly OfflineCheckInEntry[], answer: CheckInOutboxSyncResult): string[] {
  const done = new Set(answer.results.filter((result) => result.status !== "failed").map((result) => result.entryId));
  return chunk.map((entry) => entry.entryId).filter((entryId) => done.has(entryId));
}

function toWireEntry(entry: OfflineCheckInEntry): CheckInOutboxEntry {
  return {
    entryId: entry.entryId,
    pointId: entry.pointId,
    checkedInAt: entry.checkedInAt,
    ...(entry.photoKey === undefined ? {} : { photoKey: entry.photoKey }),
    ...(entry.note === undefined ? {} : { note: entry.note }),
  };
}
