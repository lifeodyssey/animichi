/**
 * Idempotent guest-draft claim persistence seam: a claim is keyed by
 * `(user_id, device_id, guest_draft_id)` and retries return the same
 * `claimedRouteId`. The durable implementation lives in the EdgeGuard SQLite
 * Durable Object; the in-memory version is the unit-test fallback.
 */

import { z } from "zod";

export const V2_GUEST_CLAIM_PATH = "/v2-guest-claims";

export function v2GuestClaimShardName(userId: string): string {
  return `v2-guest-claims:${userId}`;
}

export interface V2GuestClaimKey {
  readonly userId: string;
  readonly deviceId: string;
  readonly guestDraftId: string;
}

export interface V2GuestClaimRecord extends V2GuestClaimKey {
  readonly claimedRouteId: string;
  readonly routePersisted: boolean;
  readonly createdAt: string;
}

export interface V2GuestClaimNamespace<Id = unknown> {
  idFromName(name: string): Id;
  get(id: Id): { fetch(request: Request): Promise<Response> };
}

export interface V2GuestClaimStore {
  lookup(userId: string, deviceId: string, guestDraftId: string): Promise<V2GuestClaimRecord | undefined> | V2GuestClaimRecord | undefined;
  claim(input: V2GuestClaimKey & { readonly claimedRouteId: string; readonly routePersisted?: boolean }): Promise<V2GuestClaimRecord> | V2GuestClaimRecord;
}

const ClaimRecordSchema = z.object({
  userId: z.string(),
  deviceId: z.string(),
  guestDraftId: z.string(),
  claimedRouteId: z.string(),
  routePersisted: z.boolean(),
  createdAt: z.string(),
});
const LookupResponseSchema = z.object({ record: ClaimRecordSchema.nullable() });
const ClaimResponseSchema = z.object({ record: ClaimRecordSchema });

/** In-process fallback for tests and minimal environments without a binding. */
export class MemoryV2GuestClaimStore implements V2GuestClaimStore {
  private readonly claims = new Map<string, V2GuestClaimRecord>();
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  lookup(userId: string, deviceId: string, guestDraftId: string): V2GuestClaimRecord | undefined {
    return this.claims.get(claimKey({ userId, deviceId, guestDraftId }));
  }

  claim(input: V2GuestClaimKey & { readonly claimedRouteId: string; readonly routePersisted?: boolean }): V2GuestClaimRecord {
    const key = claimKey(input);
    const existing = this.claims.get(key);
    const routePersisted = input.routePersisted === true;
    if (existing !== undefined) {
      if (existing.routePersisted || !routePersisted) return existing;
      const upgraded: V2GuestClaimRecord = { ...existing, claimedRouteId: input.claimedRouteId, routePersisted: true };
      this.claims.set(key, upgraded);
      return upgraded;
    }
    const record: V2GuestClaimRecord = {
      userId: input.userId,
      deviceId: input.deviceId,
      guestDraftId: input.guestDraftId,
      claimedRouteId: input.claimedRouteId,
      routePersisted,
      createdAt: new Date(this.now()).toISOString(),
    };
    this.claims.set(key, record);
    return record;
  }
}

export class DurableObjectV2GuestClaimStore<Id = unknown> implements V2GuestClaimStore {
  private readonly namespace: V2GuestClaimNamespace<Id>;
  private readonly now: () => number;

  constructor(namespace: V2GuestClaimNamespace<Id>, now: () => number = () => Date.now()) {
    this.namespace = namespace;
    this.now = now;
  }

  async lookup(userId: string, deviceId: string, guestDraftId: string): Promise<V2GuestClaimRecord | undefined> {
    const response = await this.call(userId, { action: "lookup", userId, deviceId, guestDraftId });
    if (!response.ok) throw new Error(`v2 guest claim lookup answered ${String(response.status)}`);
    return LookupResponseSchema.parse(await response.json()).record ?? undefined;
  }

  async claim(input: V2GuestClaimKey & { readonly claimedRouteId: string; readonly routePersisted?: boolean }): Promise<V2GuestClaimRecord> {
    const response = await this.call(input.userId, {
      action: "claim", ...input, nowMs: this.now(),
    });
    if (!response.ok) throw new Error(`v2 guest claim answered ${String(response.status)}`);
    return ClaimResponseSchema.parse(await response.json()).record;
  }

  private call(userId: string, body: unknown): Promise<Response> {
    const shard = this.namespace.get(this.namespace.idFromName(v2GuestClaimShardName(userId)));
    return shard.fetch(new Request(`https://edge-guard${V2_GUEST_CLAIM_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }));
  }
}

function claimKey(input: V2GuestClaimKey): string {
  return JSON.stringify([input.userId, input.deviceId, input.guestDraftId]);
}
