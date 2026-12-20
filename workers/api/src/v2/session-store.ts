/**
 * v2 Session state seam for the edge gateway: the last stream emitted for a
 * session, the colocated stop groups its draft carried, explicit expiry and
 * the last planning request. `V2SessionStorePort` is the storage seam — the
 * in-memory `V2SessionStore` is the default for one isolate and tests; a
 * Durable Object or KV-backed implementation can satisfy the same interface
 * so non-sticky isolates share one session cleanly.
 */

import {
  MAX_SWAP_CANDIDATES,
  SwapStopResponseSchema,
  type CoLocatedStopGroup,
  type GuestItineraryRequest,
  type ItineraryDraftPart,
  type SessionStreamPartV2,
  type SwapStopRequest,
  type SwapStopResponse,
} from "@animichi/contract";

interface GroupEntry {
  readonly sessionId: string;
  readonly group: CoLocatedStopGroup;
}

/** Storage seam for v2 Session state. */
export interface V2SessionStorePort {
  streamOf(sessionId: string): readonly SessionStreamPartV2[] | undefined;
  record(sessionId: string, parts: readonly SessionStreamPartV2[]): void | Promise<void>;
  swap(request: SwapStopRequest): SwapStopResponse;
  isExpired?(sessionId: string): boolean;
  expire?(sessionId: string): void;
  rememberRequest?(sessionId: string, request: GuestItineraryRequest): void;
  lastRequest?(sessionId: string): GuestItineraryRequest | undefined;
}

/** Ephemeral per-isolate Session registry (default seam implementation). */
export class V2SessionStore implements V2SessionStorePort {
  private readonly streams = new Map<string, readonly SessionStreamPartV2[]>();
  private readonly groups = new Map<string, GroupEntry>();
  private readonly expired = new Set<string>();
  private readonly requests = new Map<string, GuestItineraryRequest>();

  record(sessionId: string, parts: readonly SessionStreamPartV2[]): void {
    this.streams.set(sessionId, [...parts]);
    for (const part of parts) if (part.type === "itinerary_draft") this.recordDraft(sessionId, part);
  }

  streamOf(sessionId: string): readonly SessionStreamPartV2[] | undefined {
    return this.streams.get(sessionId);
  }

  expire(sessionId: string): void {
    this.expired.add(sessionId);
  }

  isExpired(sessionId: string): boolean {
    return this.expired.has(sessionId);
  }

  rememberRequest(sessionId: string, request: GuestItineraryRequest): void {
    this.requests.set(sessionId, request);
  }

  lastRequest(sessionId: string): GuestItineraryRequest | undefined {
    return this.requests.get(sessionId);
  }

  swap(request: SwapStopRequest): SwapStopResponse {
    const entry = this.groups.get(groupKey(request.sessionId, request.groupId));
    if (entry === undefined || this.expired.has(request.sessionId)) {
      return SwapStopResponseSchema.parse({ outcome: "rejected", reason: "session_expired" });
    }
    return this.swappedResponse(request, entry);
  }

  private swappedResponse(request: SwapStopRequest, entry: GroupEntry): SwapStopResponse {
    const replacement = entry.group.swapCandidates.find((point) => point.id === request.replacementPointId);
    if (replacement === undefined) return SwapStopResponseSchema.parse({ outcome: "rejected", reason: "not_a_candidate" });
    const group = swappedGroup(entry.group, replacement.id);
    this.groups.set(groupKey(request.sessionId, request.groupId), { sessionId: request.sessionId, group });
    return SwapStopResponseSchema.parse({
      outcome: "swapped", group, undoToken: `${request.sessionId}:${group.groupId}:${replacement.id}`,
    });
  }

  private recordDraft(sessionId: string, draft: ItineraryDraftPart): void {
    for (const stop of draft.stops) {
      this.groups.set(groupKey(sessionId, stop.group.groupId), { sessionId, group: stop.group });
    }
  }
}

function groupKey(sessionId: string, groupId: string): string {
  return `${sessionId}:${groupId}`;
}

function swappedGroup(group: CoLocatedStopGroup, replacementId: string): CoLocatedStopGroup {
  const oldAnchor = group.points.find((point) => point.id === group.anchorPointId);
  const remaining = group.swapCandidates.filter((point) => point.id !== replacementId);
  const swapCandidates = [oldAnchor, ...remaining]
    .filter((point): point is NonNullable<typeof point> => point !== undefined)
    .slice(0, MAX_SWAP_CANDIDATES);
  return { ...group, anchorPointId: replacementId, swapCandidates };
}
