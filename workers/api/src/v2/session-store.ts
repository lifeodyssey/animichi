/**
 * v2 Session state seam for the edge gateway: replay parts, latest draft,
 * owner capability digest / claimed account, last planning request, metadata
 * and expiry. `V2SessionStorePort` is asynchronous because the production
 * implementation lives in the EdgeGuard SQLite Durable Object; the in-memory
 * store is the unit-test and absent-binding fallback.
 */

import {
  GuestItineraryRequestSchema,
  SessionStreamPartV2Schema,
  SwapStopResponseSchema,
  type GuestItineraryRequest,
  type ItineraryDraftPart,
  type SessionStreamPartV2,
  type SwapStopRequest,
  type SwapStopResponse,
} from "@animichi/contract";
import { z } from "zod";
import { V2ClaimConflictError, V2ClaimStorageError } from "./claim-errors.ts";
import { authorizeFirst, authorizeOwner, constantTimeEqual, type V2AccessDecision, type V2GuestAccess } from "./guest-token.ts";
import { V2_SESSION_ORIGIN, V2_SESSION_PATH, v2SessionShardName } from "./session-constants.ts";
import { latestDraftOf, replaceDraftInParts, swapSessionDraft } from "./session-swap.ts";

export interface V2SessionMetadata {
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface V2SessionSnapshot {
  readonly parts: readonly SessionStreamPartV2[] | undefined;
  readonly request: GuestItineraryRequest | undefined;
  readonly expired: boolean;
}

export type V2AccessFailure = "unauthenticated" | "forbidden";
export interface V2SessionDenial {
  readonly ok: false;
  readonly reason: V2AccessFailure;
}
export type V2SessionEnsureResult =
  | { readonly ok: true; readonly snapshot: V2SessionSnapshot }
  | V2SessionDenial;
export interface V2SessionExpired {
  readonly ok: false;
  readonly expired: true;
}
export type V2SessionRecordResult = { readonly ok: true } | V2SessionDenial | V2SessionExpired;
export type V2SessionSwapResult =
  | { readonly ok: true; readonly response: SwapStopResponse }
  | V2SessionDenial
  | V2SessionExpired;
export type V2SessionVerifyResult = "match" | "unbound" | "denied";

type MaybePromise<T> = T | Promise<T>;

/** Storage seam for v2 Session state. */
export interface V2SessionStorePort {
  ensure(sessionId: string, access: V2GuestAccess): MaybePromise<V2SessionEnsureResult>;
  record(
    sessionId: string,
    parts: readonly SessionStreamPartV2[],
    access: V2GuestAccess,
    request?: GuestItineraryRequest,
  ): MaybePromise<V2SessionRecordResult>;
  swap(request: SwapStopRequest, access: V2GuestAccess): MaybePromise<V2SessionSwapResult>;
  expire(sessionId: string): MaybePromise<void>;
  verifyOwner(sessionId: string, tokenDigest: string | undefined, userId?: string): MaybePromise<V2SessionVerifyResult>;
  claimOwner(sessionId: string, userId: string): MaybePromise<void>;
}

interface SessionRecord {
  readonly metadata: V2SessionMetadata;
  readonly ownerDigest: string | undefined;
  readonly claimedUserId: string | undefined;
  parts: readonly SessionStreamPartV2[] | undefined;
  draft: ItineraryDraftPart | undefined;
  request: GuestItineraryRequest | undefined;
  expiresAt: number;
}

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

/** In-memory Session registry (unit tests and absent-binding fallback). */
export class MemoryV2SessionStore implements V2SessionStorePort {
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  ensure(sessionId: string, access: V2GuestAccess): V2SessionEnsureResult {
    const existing = this.sessions.get(sessionId);
    if (existing === undefined) {
      const decision = authorizeFirst(access);
      if (decision !== "allowed") return denied(decision);
      const now = this.now();
      this.sessions.set(sessionId, newSession(access, now));
      return { ok: true, snapshot: { parts: undefined, request: undefined, expired: false } };
    }
    if (existing.expiresAt === 0 && existing.ownerDigest === undefined && existing.claimedUserId === undefined) {
      const decision = authorizeFirst(access);
      if (decision !== "allowed") return denied(decision);
      return { ok: true, snapshot: { parts: existing.parts, request: existing.request, expired: true } };
    }
    const owner = authorizeOwner(ownerOf(existing), access);
    if (owner !== "allowed") return denied(owner);
    return { ok: true, snapshot: snapshotOf(existing, this.now()) };
  }

  record(
    sessionId: string,
    parts: readonly SessionStreamPartV2[],
    access: V2GuestAccess,
    request?: GuestItineraryRequest,
  ): V2SessionRecordResult {
    const existing = this.sessions.get(sessionId);
    if (existing === undefined) {
      const decision = authorizeFirst(access);
      if (decision !== "allowed") return denied(decision);
      const created = newSession(access, this.now());
      this.sessions.set(sessionId, {
        ...created,
        parts: [...parts],
        draft: latestDraftOf(parts),
        request: request ?? created.request,
      });
      return { ok: true };
    }
    const owner = authorizeOwner(ownerOf(existing), access);
    if (owner !== "allowed") return denied(owner);
    if (this.now() >= existing.expiresAt) return expiredResult();
    existing.parts = [...parts];
    existing.draft = latestDraftOf(parts) ?? existing.draft;
    if (request !== undefined) existing.request = request;
    return { ok: true };
  }

  swap(request: SwapStopRequest, access: V2GuestAccess): V2SessionSwapResult {
    const existing = this.sessions.get(request.sessionId);
    if (existing === undefined) {
      const decision = authorizeFirst(access);
      if (decision !== "allowed") return denied(decision);
      return { ok: true, response: swapSessionDraft(request.sessionId, undefined, request.groupId, request.replacementPointId).response };
    }
    const owner = authorizeOwner(ownerOf(existing), access);
    if (owner !== "allowed") return denied(owner);
    if (this.now() >= existing.expiresAt) return expiredResult();
    const outcome = swapSessionDraft(request.sessionId, existing.draft, request.groupId, request.replacementPointId);
    if (outcome.draft !== undefined && outcome.response.outcome === "swapped") {
      existing.draft = outcome.draft;
      existing.parts = replaceDraftInParts(existing.parts, outcome.draft);
    }
    return { ok: true, response: outcome.response };
  }

  expire(sessionId: string): void {
    const existing = this.sessions.get(sessionId);
    if (existing === undefined) {
      this.sessions.set(sessionId, {
        ...newSession({ tokenDigest: undefined, userId: undefined }, this.now()), expiresAt: 0,
      });
      return;
    }
    existing.expiresAt = 0;
  }

  verifyOwner(sessionId: string, tokenDigest: string | undefined, userId?: string): V2SessionVerifyResult {
    const existing = this.sessions.get(sessionId);
    if (existing === undefined) return "unbound";
    if (tokenDigest === undefined || existing.ownerDigest === undefined) return "denied";
    if (!constantTimeEqual(existing.ownerDigest, tokenDigest)) return "denied";
    if (existing.claimedUserId !== undefined && existing.claimedUserId !== userId) return "denied";
    return "match";
  }

  claimOwner(sessionId: string, userId: string): void {
    const existing = this.sessions.get(sessionId);
    if (existing === undefined) throw new V2ClaimStorageError("v2 session is missing");
    if (existing.claimedUserId !== undefined && existing.claimedUserId !== userId) throw new V2ClaimConflictError();
    Object.assign(existing, { claimedUserId: userId });
  }
}

function newSession(access: V2GuestAccess, now: number): SessionRecord {
  const timestamp = new Date(now).toISOString();
  return {
    metadata: { createdAt: timestamp, updatedAt: timestamp },
    ownerDigest: access.tokenDigest,
    claimedUserId: access.userId,
    parts: undefined,
    draft: undefined,
    request: undefined,
    expiresAt: now + SESSION_TTL_MS,
  };
}

function ownerOf(record: SessionRecord): { tokenDigest: string | undefined; userId: string | undefined } {
  return { tokenDigest: record.ownerDigest, userId: record.claimedUserId };
}

function snapshotOf(record: SessionRecord, now: number): V2SessionSnapshot {
  return {
    parts: record.parts,
    request: record.request,
    expired: now >= record.expiresAt,
  };
}

function denied(reason: V2AccessDecision): V2SessionDenial {
  return { ok: false, reason: reason === "unauthenticated" ? "unauthenticated" : "forbidden" };
}

function expiredResult(): V2SessionExpired {
  return { ok: false, expired: true };
}

const SnapshotSchema = z.object({
  parts: z.array(SessionStreamPartV2Schema).optional(),
  request: GuestItineraryRequestSchema.optional(),
  expired: z.boolean(),
});

const EnsureResponseSchema = z.object({ snapshot: SnapshotSchema });
const ErrorResponseSchema = z.object({ reason: z.enum(["unauthenticated", "forbidden"]) });
const ExpiredResponseSchema = z.object({ ok: z.literal(false), expired: z.literal(true) });
const SwapResponseBodySchema = z.object({ response: z.unknown() });
const VerifyResponseSchema = z.object({ verdict: z.enum(["match", "unbound", "denied"]) });

/** Minimal EDGE_GUARD namespace shape the session store needs. */
export interface V2SessionNamespace<Id = unknown> {
  idFromName(name: string): Id;
  get(id: Id): { fetch(request: Request): Promise<Response> };
}

/** SQLite-backed session store routed per session through EDGE_GUARD. */
export class DurableObjectV2SessionStore<Id = unknown> implements V2SessionStorePort {
  private readonly namespace: V2SessionNamespace<Id>;
  private readonly now: () => number;

  constructor(namespace: V2SessionNamespace<Id>, now: () => number = () => Date.now()) {
    this.namespace = namespace;
    this.now = now;
  }

  async ensure(sessionId: string, access: V2GuestAccess): Promise<V2SessionEnsureResult> {
    const response = await this.callSession(sessionId, {
      action: "ensure", sessionId, access, nowMs: this.now(),
    });
    if (response.status === 401 || response.status === 403) return await denialOf(response);
    const body = EnsureResponseSchema.parse(await response.json());
    return { ok: true, snapshot: normalizeSnapshot(body.snapshot) };
  }

  async record(
    sessionId: string,
    parts: readonly SessionStreamPartV2[],
    access: V2GuestAccess,
    request?: GuestItineraryRequest,
  ): Promise<V2SessionRecordResult> {
    const response = await this.callSession(sessionId, {
      action: "record", sessionId, access, parts, request, nowMs: this.now(),
    });
    if (response.status === 401 || response.status === 403) return await denialOf(response);
    if (response.status === 410) return await expiredOf(response);
    if (!response.ok) throw new Error(`v2 session record answered ${String(response.status)}`);
    return { ok: true };
  }

  async swap(request: SwapStopRequest, access: V2GuestAccess): Promise<V2SessionSwapResult> {
    const response = await this.callSession(request.sessionId, {
      action: "swap", sessionId: request.sessionId, groupId: request.groupId,
      replacementPointId: request.replacementPointId, access, nowMs: this.now(),
    });
    if (response.status === 401 || response.status === 403) return await denialOf(response);
    if (response.status === 410) return await expiredOf(response);
    if (!response.ok) throw new Error(`v2 session swap answered ${String(response.status)}`);
    const body = SwapResponseBodySchema.parse(await response.json());
    return { ok: true, response: parseSwapResponse(body.response) };
  }

  async expire(sessionId: string): Promise<void> {
    await this.callSession(sessionId, { action: "expire", sessionId, nowMs: this.now() });
  }

  async verifyOwner(sessionId: string, tokenDigest: string | undefined, userId?: string): Promise<V2SessionVerifyResult> {
    const response = await this.callSession(sessionId, { action: "verify", sessionId, tokenDigest, userId });
    if (!response.ok) throw new Error(`v2 session verify answered ${String(response.status)}`);
    return VerifyResponseSchema.parse(await response.json()).verdict;
  }

  async claimOwner(sessionId: string, userId: string): Promise<void> {
    let response: Response;
    try {
      response = await this.callSession(sessionId, { action: "claim", sessionId, userId });
    } catch (error: unknown) {
      throw new V2ClaimStorageError(`v2 session claim failed: ${String(error)}`);
    }
    if (response.status === 403) throw new V2ClaimConflictError();
    if (!response.ok) throw new V2ClaimStorageError(`v2 session claim answered ${String(response.status)}`, response.status);
  }

  private callSession(sessionId: string, body: unknown): Promise<Response> {
    const shard = this.namespace.get(this.namespace.idFromName(v2SessionShardName(sessionId)));
    return shard.fetch(new Request(`${V2_SESSION_ORIGIN}${V2_SESSION_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }));
  }
}

function normalizeSnapshot(snapshot: z.infer<typeof SnapshotSchema>): V2SessionSnapshot {
  return {
    parts: snapshot.parts,
    request: snapshot.request,
    expired: snapshot.expired,
  };
}

function parseSwapResponse(raw: unknown): SwapStopResponse {
  return SwapStopResponseSchema.parse(raw);
}

async function denialOf(response: Response): Promise<V2SessionDenial> {
  const parsed = ErrorResponseSchema.safeParse(await safeJson(response));
  return { ok: false, reason: parsed.success ? parsed.data.reason : response.status === 401 ? "unauthenticated" : "forbidden" };
}

async function expiredOf(response: Response): Promise<V2SessionExpired> {
  ExpiredResponseSchema.parse(await response.json());
  return expiredResult();
}

async function safeJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}
