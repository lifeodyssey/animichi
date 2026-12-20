/**
 * Persistable seam for v2 offline check-in outbox entries.
 * Entries are keyed idempotently by `(deviceId, entryId)`; a repeat replay
 * answers `already_applied` without duplicating stored state. A Worker env
 * can inject a Durable Object / KV / SQL-backed implementation of the same
 * port so non-sticky isolates share one durable store.
 */

import type { CheckInOutboxEntry } from "@animichi/contract";
import { z } from "zod";
import { guardCall } from "../protect/guard-call-pure.ts";

/** Internal Durable Object path for per-device v2 check-in persistence. */
export const V2_CHECK_IN_PATH = "/v2-check-ins";

/** The dedicated check-in shard name; never collides with `rate:` or `budget`. */
export function v2CheckInShardName(deviceId: string): string {
  return `v2-checkins:${deviceId}`;
}

/** Minimal namespace shape the check-in store needs from the `EDGE_GUARD` binding. */
export interface V2CheckInNamespace<Id = unknown> {
  idFromName(name: string): Id;
  get(id: Id): { fetch(request: Request): Promise<Response> };
}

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
  private readonly applied = new Map<string, Map<string, CheckInOutboxEntry>>();
  private readonly fail: V2CheckInFailure | undefined;

  constructor(options: MemoryV2CheckInStoreOptions = {}) {
    this.fail = options.fail;
  }

  apply(deviceId: string, entries: readonly CheckInOutboxEntry[]): readonly V2CheckInEntryResult[] {
    return entries.map((entry) => this.applyOne(deviceId, entry));
  }

  has(deviceId: string, entryId: string): boolean {
    return this.applied.get(deviceId)?.has(entryId) ?? false;
  }

  size(): number {
    let total = 0;
    for (const entries of this.applied.values()) total += entries.size;
    return total;
  }

  private applyOne(deviceId: string, entry: CheckInOutboxEntry): V2CheckInEntryResult {
    const reason = this.fail?.(deviceId, entry);
    if (reason !== undefined) return { entryId: entry.entryId, status: "failed", reason };
    const entries = this.appliedFor(deviceId);
    if (entries.has(entry.entryId)) return { entryId: entry.entryId, status: "already_applied" };
    entries.set(entry.entryId, { ...entry });
    return { entryId: entry.entryId, status: "accepted" };
  }

  private appliedFor(deviceId: string): Map<string, CheckInOutboxEntry> {
    const existing = this.applied.get(deviceId);
    if (existing !== undefined) return existing;
    const created = new Map<string, CheckInOutboxEntry>();
    this.applied.set(deviceId, created);
    return created;
  }
}

const V2_CHECK_IN_ORIGIN = "https://edge-guard";

const StoredEntryResultSchema = z.object({
  entryId: z.string(),
  status: z.enum(["accepted", "already_applied", "failed"]),
  reason: z.string().optional(),
});

const StoredResultsSchema = z.object({ results: z.array(StoredEntryResultSchema) });

/** SQLite-backed store routed per device through the existing `EDGE_GUARD` Durable Object. */
export class DurableObjectV2CheckInStore<Id = unknown> implements V2CheckInStore {
  private readonly namespace: V2CheckInNamespace<Id>;

  constructor(namespace: V2CheckInNamespace<Id>) {
    this.namespace = namespace;
  }

  async apply(
    deviceId: string,
    entries: readonly CheckInOutboxEntry[],
  ): Promise<readonly V2CheckInEntryResult[]> {
    if (entries.length === 0) return [];
    const shard = this.namespace.get(this.namespace.idFromName(v2CheckInShardName(deviceId)));
    const response = await guardCall(shard, checkInRequest(deviceId, entries));
    const results = await parseCheckInResults(response);
    if (results !== null && results.length === entries.length
      && results.every((result, index) => result.entryId === entries[index]?.entryId)) {
      return results;
    }
    return entries.map((entry) => ({ entryId: entry.entryId, status: "failed", reason: "storage_unavailable" }));
  }
}

function checkInRequest(deviceId: string, entries: readonly CheckInOutboxEntry[]): Request {
  return new Request(`${V2_CHECK_IN_ORIGIN}${V2_CHECK_IN_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ deviceId, entries }),
  });
}

async function parseCheckInResults(response: Response | null): Promise<readonly V2CheckInEntryResult[] | null> {
  if (response === null || !response.ok) return null;
  const payload = await readJson(response);
  const parsed = StoredResultsSchema.safeParse(payload);
  return parsed.success ? parsed.data.results : null;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}
