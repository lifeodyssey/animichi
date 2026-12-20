/**
 * In-isolate v2 Session state for the edge gateway: the last stream emitted
 * for a session and the colocated stop groups its draft carried, so a swap can
 * answer from the same group identity the stream announced.
 */

import {
  MAX_SWAP_CANDIDATES,
  SwapStopResponseSchema,
  type CoLocatedStopGroup,
  type ItineraryDraftPart,
  type SessionStreamPartV2,
  type SwapStopRequest,
  type SwapStopResponse,
} from "@animichi/contract";

interface GroupEntry {
  readonly sessionId: string;
  readonly group: CoLocatedStopGroup;
}

/** Ephemeral per-app Session registry. */
export class V2SessionStore {
  private readonly streams = new Map<string, readonly SessionStreamPartV2[]>();
  private readonly groups = new Map<string, GroupEntry>();

  record(sessionId: string, parts: readonly SessionStreamPartV2[]): void {
    this.streams.set(sessionId, [...parts]);
    for (const part of parts) if (part.type === "itinerary_draft") this.recordDraft(sessionId, part);
  }

  streamOf(sessionId: string): readonly SessionStreamPartV2[] | undefined {
    return this.streams.get(sessionId);
  }

  swap(request: SwapStopRequest): SwapStopResponse {
    const key = groupKey(request.sessionId, request.groupId);
    const entry = this.groups.get(key);
    if (entry === undefined) return SwapStopResponseSchema.parse({ outcome: "rejected", reason: "session_expired" });
    const replacement = entry.group.swapCandidates.find((point) => point.id === request.replacementPointId);
    if (replacement === undefined) return SwapStopResponseSchema.parse({ outcome: "rejected", reason: "not_a_candidate" });
    const group = swappedGroup(entry.group, replacement.id);
    this.groups.set(key, { sessionId: request.sessionId, group });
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
