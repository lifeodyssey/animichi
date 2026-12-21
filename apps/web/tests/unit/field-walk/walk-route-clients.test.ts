/**
 * @vitest-environment jsdom
 *
 * SUT: `src/lib/walk/walk-route-clients.ts` + the unknown-id miss path of
 * `src/components/field-walk/lib/load-route-detail.ts` — the live wire
 * composition itself against the contract-typed MSW swimlane, never a fake
 * port: both client arms (the Users saved-routes read and the Route-Planning
 * itinerary plan) run end to end, and a route id the caller does not own
 * resolves to `undefined` instead of throwing.
 */

import { describe, expect, it } from "vitest";
import { server } from "../../msw/node";
import { userSavedRoutesHandler, SAVED_ROUTE_ID } from "../../msw/user-routes";
import { routePlanningItineraryHandler } from "../../msw/route-planning-itinerary";
import { liveRouteDetailPort } from "../../../src/lib/walk/walk-route-clients";
import { loadOwnedRouteDetail } from "../../../src/components/field-walk/lib/load-route-detail";

describe("liveRouteDetailPort against the wire", () => {
  it("listOwned answers the caller's saved routes over MSW", async () => {
    server.use(userSavedRoutesHandler);
    const result = await liveRouteDetailPort.listOwned();
    expect(result.saved_routes.length).toBe(3);
    expect(result.saved_routes.some((route) => route.id === SAVED_ROUTE_ID)).toBe(true);
  });

  it("planItinerary answers the timed itinerary over MSW", async () => {
    server.use(routePlanningItineraryHandler);
    const itinerary = await liveRouteDetailPort.planItinerary(["p1", "p2"]);
    expect(itinerary.point_count).toBe(3);
    expect(itinerary.ordered_points.length).toBe(3);
  });
});

describe("loadOwnedRouteDetail miss path", () => {
  it("resolves undefined for a route id the caller does not own", async () => {
    server.use(userSavedRoutesHandler, routePlanningItineraryHandler);
    const detail = await loadOwnedRouteDetail(liveRouteDetailPort, "99999999-9999-4999-8999-999999999999");
    expect(detail).toBeUndefined();
  });

  it("composes listOwned then planItinerary for an owned route", async () => {
    server.use(userSavedRoutesHandler, routePlanningItineraryHandler);
    const detail = await loadOwnedRouteDetail(liveRouteDetailPort, SAVED_ROUTE_ID);
    expect(detail?.title).toBe("Suga Shrine loop");
    expect(detail?.itinerary.ordered_points.length).toBe(3);
  });
});
