import type { Itinerary } from "@animichi/contract";
import type { RouteDetail } from "../../../src/features/route-detail/lib/data-state";

/** A planned itinerary over the named stops, each half an hour long. */
export function makeItinerary(stopNames: readonly string[]): Itinerary {
  const stops = stopNames.map((name, index) => ({
    cluster_id: name, name, arrive: "09:00", depart: "09:30", dwell_minutes: 30, lat: 34.9 + index * 0.01, lng: 135.8, photo_count: 1,
  }));
  return { ordered_points: [], point_count: stops.length, timed_itinerary: { stops, legs: [], total_minutes: 60, total_distance_m: 500 } };
}

/** A saved, undated two-stop route nobody has checked in to. */
export function makeRouteDetail(overrides: Partial<RouteDetail> = {}): RouteDetail {
  return {
    id: "r1", title: "Suga Shrine loop", status: "saved", scheduledDate: null,
    itinerary: makeItinerary(["A", "B"]), checkins: [], ...overrides,
  };
}
