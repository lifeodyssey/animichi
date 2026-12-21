/**
 * Pure projections of the SavedRoute reads the timetable composes: selecting
 * one owned route out of the caller's list and assembling the two reads the
 * view needs. The list itself is the Users service's; nothing here mutates.
 */

import type { SavedRoute } from "@animichi/contract";

/** Select one owned route by id; absence is explicit, never undefined-as-any. */
export function selectOwnedRoute(routes: readonly SavedRoute[], routeId: string): SavedRoute | undefined {
  return routes.find((route) => route.id === routeId);
}
