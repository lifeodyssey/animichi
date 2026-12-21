/**
 * The walk's owned saved-route read journey — the narrow composition of the
 * Users client (the caller's saved routes) and the Route-Planning reader
 * (`planItinerary` hydrates the timed itinerary) that `/walk/$id` needs.
 * Self-contained inside field-walk: the legacy `features/route-detail/`
 * module this composition once shared is retired by a sibling ticket, and
 * the walk's hydration must never depend on a directory it does not own.
 *
 * Narrower than the page-oriented original on purpose: the walk needs only
 * the route's title and its planned itinerary — no 404 projection, no view
 * model. A missing or unreadable route is `undefined`, never a throw: the
 * loader falls back to the offline snapshot, and hydration must never wedge.
 */

import type { Itinerary, SavedRoute } from "@animichi/contract";

/** The two outbound reads the journey composes. */
export interface WalkRouteReadPort {
  /** The caller's owned saved routes (Users client). */
  listOwned(): Promise<{ readonly saved_routes: readonly SavedRoute[] }>;
  /** The timed itinerary over the route's points (Route-Planning reader). */
  planItinerary(pointIds: readonly string[]): Promise<Itinerary>;
}

/** One owned route's walk payload: its title and its planned itinerary. */
export interface WalkRouteDetail {
  readonly title: string;
  readonly itinerary: Itinerary;
}

/* The walk owns no notFound door: an unknown id is simply nothing to load,
 * and the route-keyed offline snapshot decides what the walker sees. */
function selectOwnedRoute(routes: readonly SavedRoute[], routeId: string): SavedRoute | undefined {
  return routes.find((route) => route.id === routeId);
}

/** Load one owned route's walk payload, undefined when it is not the caller's. */
export async function loadOwnedRouteDetail(port: WalkRouteReadPort, routeId: string): Promise<WalkRouteDetail | undefined> {
  const { saved_routes } = await port.listOwned();
  const route = selectOwnedRoute(saved_routes, routeId);
  if (route === undefined) return undefined;
  const itinerary = await port.planItinerary(route.point_ids);
  return { title: route.title, itinerary };
}
