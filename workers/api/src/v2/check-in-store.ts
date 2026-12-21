/**
 * Persistable seam for v2 offline check-in outbox entries and device
 * ownership. Entries are keyed idempotently by `(deviceId, entryId)`; a
 * repeat replay answers `already_applied` without duplicating stored state.
 * The device's owner capability digest is bound on the first sync and every
 * later read/write must match it or the claimed authenticated user.
 */

import type { CheckInOutboxEntry } from "@animichi/contract";
import { z } from "zod";
import { guardCall } from "../protect/guard-call-pure.ts";
import { V2ClaimConflictError, V2ClaimStorageError } from "./claim-errors.ts";
import { authorizeFirst, authorizeOwner, constantTimeEqual, type V2AccessDecision, type V2GuestAccess } from "./guest-token.ts";

/** Internal Durable Object path for per-device v2 check-in persistence. */
export const V2_CHECK_IN_PATH = "/v2-check-ins";
/** Internal Durable Object path for device ownership verification/claiming. */
export const V2_CHECK_IN_OWNER_PATH = "/v2-check-in-owner";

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

export type V2CheckInFailReason = "unauthenticated" | "forbidden";
export type V2CheckInApplyResult =
  | { readonly ok: true; readonly results: readonly V2CheckInEntryResult[] }
  | { readonly ok: false; readonly reason: V2CheckInFailReason };
export type V2DeviceVerifyResult = "match" | "unbound" | "denied";

/** Persistence port for v2 check-in outbox replay. */
export interface V2CheckInStore {
  apply(
    deviceId: string,
    entries: readonly CheckInOutboxEntry[],
    access: V2GuestAccess,
  ): Promise<V2CheckInApplyResult> | V2CheckInApplyResult;
  verifyDevice(deviceId: string, tokenDigest: string | undefined, userId?: string): Promise<V2DeviceVerifyResult> | V2DeviceVerifyResult;
  claimDevice(deviceId: string, userId: string, tokenDigest: string | undefined): Promise<void> | void;
}

export type V2CheckInFailure = (deviceId: string, entry: CheckInOutboxEntry) => string | undefined;

export interface MemoryV2CheckInStoreOptions {
  /** Optional failure injector for partial-batch and retry tests. */
  readonly fail?: V2CheckInFailure;
}

interface DeviceOwner {
  readonly tokenDigest: string | undefined;
  readonly userId: string | undefined;
}

/** Default in-process store for tests and single-isolate development. */
export class MemoryV2CheckInStore implements V2CheckInStore {
  private readonly applied = new Map<string, Map<string, CheckInOutboxEntry>>();
  private readonly owners = new Map<string, DeviceOwner>();
  private readonly fail: V2CheckInFailure | undefined;

  constructor(options: MemoryV2CheckInStoreOptions = {}) {
    this.fail = options.fail;
  }

  apply(
    deviceId: string,
    entries: readonly CheckInOutboxEntry[],
    access: V2GuestAccess,
  ): V2CheckInApplyResult {
    const owner = this.authorizeForWrite(deviceId, access);
    if (owner !== "allowed") return { ok: false, reason: owner === "unauthenticated" ? "unauthenticated" : "forbidden" };
    return { ok: true, results: entries.map((entry) => this.applyOne(deviceId, entry)) };
  }

  verifyDevice(deviceId: string, tokenDigest: string | undefined, userId?: string): V2DeviceVerifyResult {
    const owner = this.owners.get(deviceId);
    if (owner === undefined) return "unbound";
    if (tokenDigest === undefined || owner.tokenDigest === undefined) return "denied";
    if (!constantTimeEqual(owner.tokenDigest, tokenDigest)) return "denied";
    if (owner.userId !== undefined && owner.userId !== userId) return "denied";
    return "match";
  }

  claimDevice(deviceId: string, userId: string, tokenDigest: string | undefined): void {
    const owner = this.owners.get(deviceId);
    if (owner?.userId !== undefined && owner.userId !== userId) {
      throw new V2ClaimConflictError();
    }
    this.owners.set(deviceId, {
      tokenDigest: owner?.tokenDigest ?? tokenDigest,
      userId,
    });
  }

  has(deviceId: string, entryId: string): boolean {
    return this.applied.get(deviceId)?.has(entryId) ?? false;
  }

  size(): number {
    let total = 0;
    for (const entries of this.applied.values()) total += entries.size;
    return total;
  }

  private authorizeForWrite(deviceId: string, access: V2GuestAccess): V2AccessDecision {
    const owner = this.owners.get(deviceId);
    if (owner === undefined) {
      const decision = authorizeFirst(access);
      if (decision !== "allowed") return decision;
      this.owners.set(deviceId, { tokenDigest: access.tokenDigest, userId: access.userId });
      return "allowed";
    }
    return authorizeOwner(owner, access);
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
const StoredDenialSchema = z.object({ reason: z.enum(["unauthenticated", "forbidden"]) });
const StoredVerifySchema = z.object({ verdict: z.enum(["match", "unbound", "denied"]) });

/** SQLite-backed store routed per device through the existing `EDGE_GUARD` Durable Object. */
export class DurableObjectV2CheckInStore<Id = unknown> implements V2CheckInStore {
  private readonly namespace: V2CheckInNamespace<Id>;

  constructor(namespace: V2CheckInNamespace<Id>) {
    this.namespace = namespace;
  }

  async apply(
    deviceId: string,
    entries: readonly CheckInOutboxEntry[],
    access: V2GuestAccess,
  ): Promise<V2CheckInApplyResult> {
    if (entries.length === 0) return { ok: true, results: [] };
    const shard = this.namespace.get(this.namespace.idFromName(v2CheckInShardName(deviceId)));
    const response = await guardCall(shard, checkInRequest(deviceId, entries, access));
    if (response === null) {
      return { ok: true, results: entries.map((entry) => ({ entryId: entry.entryId, status: "failed", reason: "storage_unavailable" })) };
    }
    if (response.status === 401 || response.status === 403) {
      const denial = StoredDenialSchema.safeParse(await safeReadJson(response));
      return {
        ok: false,
        reason: denial.success ? denial.data.reason : response.status === 401 ? "unauthenticated" : "forbidden",
      };
    }
    const results = await parseCheckInResults(response);
    if (results !== null && results.length === entries.length
      && results.every((result, index) => result.entryId === entries[index]?.entryId)) {
      return { ok: true, results };
    }
    return { ok: true, results: entries.map((entry) => ({ entryId: entry.entryId, status: "failed", reason: "storage_unavailable" })) };
  }

  async verifyDevice(deviceId: string, tokenDigest: string | undefined, userId?: string): Promise<V2DeviceVerifyResult> {
    const shard = this.namespace.get(this.namespace.idFromName(v2CheckInShardName(deviceId)));
    const response = await guardCall(shard, ownerRequest({ action: "verify", deviceId, tokenDigest, userId }));
    if (response === null || !response.ok) return "denied";
    const parsed = StoredVerifySchema.safeParse(await safeReadJson(response));
    return parsed.success ? parsed.data.verdict : "denied";
  }

  async claimDevice(deviceId: string, userId: string, tokenDigest: string | undefined): Promise<void> {
    const shard = this.namespace.get(this.namespace.idFromName(v2CheckInShardName(deviceId)));
    const response = await guardCall(shard, ownerRequest({ action: "claim", deviceId, userId, tokenDigest }));
    if (response === null) throw new V2ClaimStorageError("v2 check-in device claim did not answer");
    if (response.status === 403) throw new V2ClaimConflictError();
    if (!response.ok) throw new V2ClaimStorageError(`v2 check-in device claim answered ${String(response.status)}`, response.status);
  }
}

function checkInRequest(deviceId: string, entries: readonly CheckInOutboxEntry[], access: V2GuestAccess): Request {
  const body = {
    deviceId,
    entries,
    access: {
      ...(access.tokenDigest === undefined ? {} : { tokenDigest: access.tokenDigest }),
      ...(access.userId === undefined ? {} : { userId: access.userId }),
    },
  };
  return new Request(`${V2_CHECK_IN_ORIGIN}${V2_CHECK_IN_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function ownerRequest(body: Record<string, unknown>): Request {
  return new Request(`${V2_CHECK_IN_ORIGIN}${V2_CHECK_IN_OWNER_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function parseCheckInResults(response: Response | null): Promise<readonly V2CheckInEntryResult[] | null> {
  if (response === null || !response.ok) return null;
  const parsed = StoredResultsSchema.safeParse(await safeReadJson(response));
  return parsed.success ? parsed.data.results : null;
}

async function safeReadJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}
