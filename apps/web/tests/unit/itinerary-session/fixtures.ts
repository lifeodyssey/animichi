import type { ItineraryDraftPart, Point } from "@animichi/contract";
import type { V4RuntimePorts } from "../../../src/platform/ports";
import { createMemoryWorkbenchGateway, type MemoryWorkbenchGateway, type MemoryWorkbenchOptions } from "../../../src/platform/workbench/memory";
import { createMemoryGuestStore, type MemoryGuestStore } from "../../../src/platform/guest-store/memory";
import { createHeadlessMapSurfaceAdapter } from "../../../src/platform/map-surface/headless";
import { createCaptureShareExportAdapter } from "../../../src/platform/share/capture";
import { createFakeGeoAdapter } from "../../../src/platform/geo";
import type { StageSeed } from "../../../src/features/itinerary-session/contract";

export const POINT_A: Point = { id: "a", name: "Point A", bangumi_id: "b-1", screenshot_url: "a.jpg", latitude: 35, longitude: 135 };
export const POINT_B: Point = { id: "b", name: "Point B", bangumi_id: "b-1", screenshot_url: "b.jpg", latitude: 35.00005, longitude: 135 };
export const DURATION = { transitMinutes: 1, walkMinutes: 2, dwellMinutes: 3 };

export const SEED: StageSeed = {
  sessionId: "s-1",
  draftId: "draft-1",
  clusters: [{ groupId: "a", anchorPoint: POINT_A, memberPoints: [POINT_B], swapCandidates: [POINT_B], duration: DURATION }],
  totalPointCount: 2,
};

export const DRAFT: ItineraryDraftPart = {
  type: "itinerary_draft",
  draftId: "draft-1",
  stops: [{ group: { groupId: "a", anchorPointId: "a", points: [POINT_A, POINT_B], swapCandidates: [POINT_B] }, duration: DURATION }],
  duration: DURATION,
  totalPointCount: 2,
};

export interface RuntimeFixture {
  readonly ports: V4RuntimePorts;
  readonly workbench: MemoryWorkbenchGateway;
  readonly guestStore: MemoryGuestStore;
}

export function makeRuntime(workbench: MemoryWorkbenchOptions = {}): RuntimeFixture {
  const gateway = createMemoryWorkbenchGateway({ authStatus: { status: "signed_in", accountId: "u1" }, ...workbench });
  const guestStore = createMemoryGuestStore();
  return {
    workbench: gateway,
    guestStore,
    ports: {
      workbench: gateway,
      guestStore,
      mapSurface: createHeadlessMapSurfaceAdapter(),
      shareExport: createCaptureShareExportAdapter(),
      geo: createFakeGeoAdapter({ status: "granted", lat: 35, lng: 135 }),
    },
  };
}
