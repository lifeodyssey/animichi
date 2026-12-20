/**
 * In-memory and persistable seam for v2 offline check-in outbox entries.
 * Entries are keyed idempotently by `(deviceId, entryId)`; a repeat replay
 * answers `already_applied` without duplicating stored state. A Worker env
 * can inject a Durable Object / KV / SQL-backed implementation of the same
 * port so non-sticky isolates share one durable store.
 */

import type { CheckInOutboxEntry } from "@animichi/contract";

export type V2CheckInEntryStatus = "accepted" | "already_applied" | "failed";

export interface V2CheckInEntryResult {
  readonly entryId: string;
  readonly status: V2CheckInEntryStatus;
  readonly reason?: string;
}

/** Persistence port for v2 check-in outbox replay. */
export interface V2CheckInStore {
  apply(
    deviceId: string,
    entries: readonly CheckInOutboxEntry[],
  ): Promise<readonly V2CheckInEntryResult[]> | readonly V2CheckInEntryResult[];
}

export type V2CheckInFailure = (deviceId: string, entry: CheckInOutboxEntry) => string | undefined;

export interface MemoryV2CheckInStoreOptions {
  /** Optional failure injector for partial-batch and retry tests. */
  readonly fail?: V2CheckInFailure;
}

/** Default in-process store for tests and single-isolate development. */
export class MemoryV2CheckInStore implements V2CheckInStore {
  private readonly applied = new Map<string, CheckInOutboxEntry>();
  private readonly fail: V2CheckInFailure | undefined;

  constructor(options: MemoryV2CheckInStoreOptions = {}) {
    this.fail = options.fail;
  }

  apply(deviceId: string, entries: readonly CheckInOutboxEntry[]): readonly V2CheckInEntryResult[] {
    return entries.map((entry) => this.applyOne(deviceId, entry));
  }

  has(deviceId: string, entryId: string): boolean {
    return this.applied.has(checkInKey(deviceId, entryId));
  }

  size(): number {
    return this.applied.size;
  }

  private applyOne(deviceId: string, entry: CheckInOutboxEntry): V2CheckInEntryResult {
    const reason = this.fail?.(deviceId, entry);
    if (reason !== undefined) return { entryId: entry.entryId, status: "failed", reason };
    const key = checkInKey(deviceId, entry.entryId);
    if (this.applied.has(key)) return { entryId: entry.entryId, status: "already_applied" };
    this.applied.set(key, { ...entry });
    return { entryId: entry.entryId, status: "accepted" };
  }
}

function checkInKey(deviceId: string, entryId: string): string {
  return `${deviceId}:${entryId}`;
}
