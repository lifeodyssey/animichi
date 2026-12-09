import { describe, expect, it } from "vitest";
import {
  ROUTE_DETAIL_SCHEMA_VERSION,
  completedTotals,
  deriveRouteDataState,
  isRouteEmpty,
  isToday,
} from "../../../src/features/route-detail/lib/data-state";
import { makeItinerary, makeRouteDetail } from "./make-route-detail";

const NOW = new Date("2026-07-20T09:00:00");

describe("isRouteEmpty", () => {
  it("is true only when there is no stop to draw", () => {
    expect(isRouteEmpty(makeRouteDetail({ itinerary: makeItinerary([]) }))).toBe(true);
    expect(isRouteEmpty(makeRouteDetail({ itinerary: makeItinerary(["A"]) }))).toBe(false);
  });
});

describe("deriveRouteDataState priority (completed > today > weekday)", () => {
  it("returns completed when a route is both today and completed", () => {
    const detail = makeRouteDetail({ status: "completed", scheduledDate: "2026-07-20" });
    expect(deriveRouteDataState(detail, NOW)).toBe("completed");
  });

  it("returns today for a route dated for the given day", () => {
    expect(deriveRouteDataState(makeRouteDetail({ scheduledDate: "2026-07-20" }), NOW)).toBe("today");
  });

  it("returns weekday for a saved route dated on another day", () => {
    expect(deriveRouteDataState(makeRouteDetail({ scheduledDate: "2026-07-19" }), NOW)).toBe("weekday");
  });

  it("returns weekday for a route with no scheduled date", () => {
    expect(deriveRouteDataState(makeRouteDetail(), NOW)).toBe("weekday");
  });
});

describe("isToday", () => {
  it("is false when no date is scheduled", () => {
    expect(isToday(makeRouteDetail(), NOW)).toBe(false);
  });

  it("is true only on the matching calendar day", () => {
    expect(isToday(makeRouteDetail({ scheduledDate: "2026-07-20" }), NOW)).toBe(true);
  });
});

describe("completedTotals", () => {
  it("counts check-ins against the itinerary stop count", () => {
    const detail = makeRouteDetail({ checkins: ["A", "B"], itinerary: makeItinerary(["A", "B"]) });
    expect(completedTotals(detail)).toEqual({ done: 2, total: 2 });
  });

  it("reports zero total when there is no stop to draw", () => {
    expect(completedTotals(makeRouteDetail({ itinerary: makeItinerary([]) }))).toEqual({ done: 0, total: 0 });
  });
});

describe("schema version", () => {
  it("exposes the current route-detail schema version", () => {
    expect(ROUTE_DETAIL_SCHEMA_VERSION).toBe(1);
  });
});
