import { QueryClientContext, useSuspenseQuery } from "@tanstack/react-query";
import { useContext, useEffect, useState } from "react";
import type { Itinerary, SavedRoute } from "@animichi/contract";
import { routePlanning, users } from "../../api/orpc";
import { projectRouteDetail } from "./load-route-detail";
import type { RouteDetail } from "./lib/data-state";

/** Query options for the caller's saved routes, shared by the route-detail
 * loader (`queryClient.query` prefetch + existence check, run in the browser
 * because the session lives there) and the suspense hook (the cached read, so
 * no double fetch). */
export function listSavedRoutesOptions() {
  return users().listSavedRoutes.queryOptions();
}

/** Query options for reading one saved route by id, shared by the route-detail
 * loader (`queryClient.ensureQueryData` prefetch + existence check) and the
 * suspense hook (the cached read, so no double fetch). */
export function getSavedRouteOptions(routeId: string) {
  return users().getSavedRoute.queryOptions({ input: { id: routeId } });
}

/** Query options for planning the itinerary over a route's points. */
export function planItineraryOptions(pointIds: readonly string[]) {
  return routePlanning().planItinerary.queryOptions({ input: { point_ids: [...pointIds] } });
}

export function useSavedRoutes() {
  return useSuspenseQuery(listSavedRoutesOptions());
}

export function useSavedRoute(routeId: string) {
  return useSuspenseQuery(getSavedRouteOptions(routeId));
}

/** Suspense hook for one route's detail: single owned route -> itinerary. */
export function useRouteDetail(routeId: string): RouteDetail {
  const { data: route } = useSavedRoute(routeId);
  const { data: itinerary } = useSuspenseQuery(planItineraryOptions(route.point_ids));
  return projectRouteDetail(route, itinerary);
}

/** A visitor the gateway no longer knows must read their routes again after the login: the
 * cached routes and plans were fetched under the session that is gone. */
export function useForgetSignedInReads(): void {
  const client = useContext(QueryClientContext);
  useEffect(() => {
    client?.removeQueries({ queryKey: users().listSavedRoutes.key() });
    client?.removeQueries({ queryKey: users().getSavedRoute.key() });
    client?.removeQueries({ queryKey: routePlanning().planItinerary.key() });
  }, [client]);
}

/** Live read port bound to the Users and RoutePlanning clients (test seams use a fake). */
export const liveRouteDetailPort = {
  listOwned: async (): Promise<{ readonly saved_routes: readonly SavedRoute[] }> => users().listSavedRoutes.call(),
  planItinerary: async (pointIds: readonly string[]): Promise<Itinerary> => routePlanning().planItinerary.call({ point_ids: [...pointIds] }),
};

function msUntilNextLocalDay(from: Date): number {
  const midnight = new Date(from);
  midnight.setHours(24, 0, 0, 0);
  return midnight.getTime() - from.getTime() + 1000;
}

/** The loader's `now`, re-sampled at each local midnight so a long-mounted
 * page flips its "today" state without waiting for loader revalidation. */
export function useDayClock(isoNow: string): Date {
  const [now, setNow] = useState(() => new Date(isoNow));
  useEffect(() => {
    const timer = setTimeout(() => { setNow(new Date()); }, msUntilNextLocalDay(now));
    return () => { clearTimeout(timer); };
  }, [now]);
  return now;
}
