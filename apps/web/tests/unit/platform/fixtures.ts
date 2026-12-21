import type { ItineraryDraftPart, Point, SessionStreamPartV2 } from "@animichi/contract";

export const POINT_A: Point = { id: "a", name: "Point A", bangumi_id: "b-1", screenshot_url: "a.jpg", latitude: 35, longitude: 135 };
export const POINT_B: Point = { id: "b", name: "Point B", bangumi_id: "b-1", screenshot_url: "b.jpg", latitude: 35.00005, longitude: 135 };
export const ZERO_DURATION = { transitMinutes: 0, walkMinutes: 4, dwellMinutes: 8 } as const;

export const TEST_DRAFT: ItineraryDraftPart = {
  type: "itinerary_draft",
  draftId: "draft-1",
  stops: [{ group: { groupId: "a", anchorPointId: "a", points: [POINT_A, POINT_B], swapCandidates: [POINT_B] }, duration: { ...ZERO_DURATION } }],
  duration: { ...ZERO_DURATION },
  totalPointCount: 2,
};

export const TEST_STREAM_PARTS: readonly SessionStreamPartV2[] = [
  { type: "fox_stage", stage: "planning" },
  TEST_DRAFT,
];
