/**
 * Offline mountain 巡礼済 check-in outbox: enqueue locally while disconnected
 * and replay idempotently on reconnect. Only entries the server accepted (or
 * already applied) are dropped; failed entries stay in the outbox for replay.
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

/** Replay the outbox in order, chunked to the contract batch cap; returns the synced count. */
export async function replayCheckInOutbox(ports: OutboxPorts, deviceId: string, signal?: AbortSignal): Promise<number> {
  const entries = dedupeEntries(await ports.guestStore.readCheckInOutbox());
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
  return { entryId: entry.entryId, pointId: entry.pointId, checkedInAt: entry.checkedInAt, photoKey: entry.photoKey, note: entry.note };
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
