import type { Itinerary, SavedRoute } from "@animichi/contract";
import type { Page } from "@playwright/test";

/** A signed-in visitor's saved route and the plan the gateway answers for it. */
const ROUTE_ID = "22222222-2222-4222-8222-222222222222";
export const ROUTE_PATH = `/routes/${ROUTE_ID}`;

const SHOT_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

/** One stop as a case names it; what it leaves out, a healthy stop has. */
export interface PlannedPlace {
  readonly name: string;
  readonly lat?: number;
  readonly lng?: number;
  readonly arrive?: string;
  readonly depart?: string;
  /** `""` is what the catalog sends for a point with no picture. */
  readonly screenshot?: string;
}

type TimedStop = Itinerary["timed_itinerary"]["stops"][number];
type OrderedPoint = Itinerary["ordered_points"][number];

function idOf(index: number): string {
  return `p${String(index + 1)}`;
}

function timedStop(place: PlannedPlace, index: number): TimedStop {
  return {
    cluster_id: idOf(index), name: place.name, dwell_minutes: 20, photo_count: 1,
    arrive: place.arrive ?? "09:00", depart: place.depart ?? "09:20",
    lat: place.lat ?? 34.88 + index * 0.002, lng: place.lng ?? 135.79 + index * 0.003,
  };
}

function orderedPoint(place: PlannedPlace, index: number): OrderedPoint {
  const { lat, lng } = timedStop(place, index);
  return { id: idOf(index), name: place.name, bangumi_id: "115908", latitude: lat, longitude: lng, screenshot_url: place.screenshot ?? `/img/${idOf(index)}.png` };
}

export function plannedItinerary(places: readonly PlannedPlace[]): Itinerary {
  const stops = places.map(timedStop);
  const legs = stops.slice(1).map((stop, index) => ({
    from_id: idOf(index), to_id: stop.cluster_id, mode: "walk" as const, duration_minutes: index + 5, distance_m: 400,
  }));
  return {
    ordered_points: places.map(orderedPoint), point_count: places.length,
    timed_itinerary: { stops, legs, total_minutes: 120, total_distance_m: 800, spot_count: places.length, pacing: "normal" },
  };
}

export const THREE_PLACES: readonly PlannedPlace[] = [
  { name: "宇治橋", arrive: "09:00", depart: "09:20", lat: 34.8931, lng: 135.79 },
  { name: "宇治神社", arrive: "09:25", depart: "09:45", lat: 34.8921, lng: 135.81 },
  { name: "大吉山展望台", arrive: "09:51", depart: "10:11", lat: 34.8902, lng: 135.83 },
];

type SavedRouteVisit = Readonly<{ places: readonly PlannedPlace[]; route?: Partial<SavedRoute>; search?: string }>;

function savedRoute(overrides: Partial<SavedRoute> = {}): SavedRoute {
  const at = "2026-12-01T00:00:00.000Z";
  return { id: ROUTE_ID, title: "宇治めぐり", point_ids: ["p1", "p2", "p3"], status: "saved", saved_at: at, updated_at: at, ...overrides };
}

/** The frames the planned stops point at, and the one that has gone. */
export async function stubPictures(page: Page): Promise<void> {
  await page.route("**/img/*.png*", (request) => request.fulfill({ body: SHOT_PNG, contentType: "image/png" }));
  await page.route("**/img/gone.png*", (request) => request.fulfill({ status: 404, body: "" }));
}

export async function openSavedRoute(page: Page, { places, route, search = "" }: SavedRouteVisit): Promise<void> {
  await stubPictures(page);
  const saved = savedRoute(route);
  await page.route(`**/v1/users/saved-routes/${saved.id}`, (request) => request.fulfill({ json: saved }));
  await page.route("**/v1/itinerary", (request) => request.fulfill({ json: plannedItinerary(places) }));
  await page.goto(`${ROUTE_PATH}${search}`);
}
