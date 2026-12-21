/**
 * Pure v2 Session swap transformation: one confirmed swap updates both the
 * validated group table and the replayed itinerary_draft part, so a reconnect
 * can never show the pre-swap anchor while later swaps validate against the
 * new one.
 */

import {
  MAX_SWAP_CANDIDATES,
  SwapStopResponseSchema,
  type CoLocatedStopGroup,
  type ItineraryDraftPart,
  type SessionStreamPartV2,
  type SwapStopResponse,
} from "@animichi/contract";

export interface DraftSwapOutcome {
  readonly response: SwapStopResponse;
  readonly draft: ItineraryDraftPart | undefined;
}

export function latestDraftOf(parts: readonly SessionStreamPartV2[] | undefined): ItineraryDraftPart | undefined {
  if (parts === undefined) return undefined;
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index];
    if (part?.type === "itinerary_draft") return part;
  }
  return undefined;
}

export function swapSessionDraft(
  sessionId: string,
  draft: ItineraryDraftPart | undefined,
  groupId: string,
  replacementPointId: string,
): DraftSwapOutcome {
  const stop = draft?.stops.find((entry) => entry.group.groupId === groupId);
  if (draft === undefined || stop === undefined) {
    return { response: rejected("session_expired"), draft };
  }
  const replacement = stop.group.swapCandidates.find((point) => point.id === replacementPointId);
  if (replacement === undefined) return { response: rejected("not_a_candidate"), draft };
  const group = swappedGroup(stop.group, replacement.id);
  const updated: ItineraryDraftPart = {
    ...draft,
    stops: draft.stops.map((entry) => entry === stop ? { ...entry, group } : entry),
  };
  return {
    response: SwapStopResponseSchema.parse({
      outcome: "swapped",
      group,
      undoToken: `${sessionId}:${group.groupId}:${replacement.id}`,
    }),
    draft: updated,
  };
}

export function replaceDraftInParts(
  parts: readonly SessionStreamPartV2[] | undefined,
  draft: ItineraryDraftPart,
): readonly SessionStreamPartV2[] | undefined {
  if (parts === undefined) return undefined;
  return parts.map((part) => part.type === "itinerary_draft" && part.draftId === draft.draftId ? draft : part);
}

function rejected(reason: "session_expired" | "not_a_candidate"): SwapStopResponse {
  return SwapStopResponseSchema.parse({ outcome: "rejected", reason });
}

function swappedGroup(group: CoLocatedStopGroup, replacementId: string): CoLocatedStopGroup {
  const oldAnchor = group.points.find((point) => point.id === group.anchorPointId);
  const remaining = group.swapCandidates.filter((point) => point.id !== replacementId);
  const swapCandidates = [oldAnchor, ...remaining]
    .filter((point): point is NonNullable<typeof point> => point !== undefined)
    .slice(0, MAX_SWAP_CANDIDATES);
  return { ...group, anchorPointId: replacementId, swapCandidates };
}
