import type { Itinerary, SavedRouteStatus } from "@animichi/contract";

/**
 * The route detail page is one living document, not three patched-together
 * screens (spec-route-detail §1): the same page lights up different elements
 * from the data. This module derives that data-illuminated state purely, with
 * the clock injected so it is deterministic under test.
 */

/** Additive-only payload version for the route-detail generative components. */
export const ROUTE_DETAIL_SCHEMA_VERSION = 1;

/** Which elements the page illuminates, chosen by data (never a mode toggle). */
export type RouteDataState = "completed" | "today" | "weekday";

/**
 * Composed route-detail view model: the contract itinerary plus the user
 * metadata the data-illuminated states read. `scheduledDate` is the S2.8
 * integration seam — null until the detail endpoint enriches it.
 */
export interface RouteDetail {
  readonly id: string;
  readonly title: string;
  readonly status: SavedRouteStatus;
  readonly scheduledDate: string | null;
  readonly itinerary: Itinerary;
  readonly checkins: readonly string[];
}

/** The stops there are to draw: a saved place since taken down is not one. */
function stopCount(detail: RouteDetail): number {
  return detail.itinerary.timed_itinerary.stops.length;
}

/** A route with no stop to draw renders the empty state. */
export function isRouteEmpty(detail: RouteDetail): boolean {
  return stopCount(detail) === 0;
}

function isSameCalendarDay(dateIso: string, now: Date): boolean {
  const scheduled = new Date(`${dateIso}T00:00:00`);
  const sameMonth = scheduled.getMonth() === now.getMonth();
  const sameDate = scheduled.getDate() === now.getDate();
  return scheduled.getFullYear() === now.getFullYear() && sameMonth && sameDate;
}

/** True when the route is dated for `now`'s calendar day. */
export function isToday(detail: RouteDetail, now: Date): boolean {
  return detail.scheduledDate !== null && isSameCalendarDay(detail.scheduledDate, now);
}

/** Priority rule: completed > today > weekday (never two banners at once). */
export function deriveRouteDataState(detail: RouteDetail, now: Date): RouteDataState {
  if (detail.status === "completed") return "completed";
  if (isToday(detail, now)) return "today";
  return "weekday";
}

/** Check-in count against the loaded itinerary's stop count (完走 N/total). */
export function completedTotals(detail: RouteDetail): { readonly done: number; readonly total: number } {
  return { done: detail.checkins.length, total: stopCount(detail) };
}
