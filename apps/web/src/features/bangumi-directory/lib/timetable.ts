/**
 * Pure projection of the catalog `Itinerary` wire shape into the timetable
 * view model. The v2 law is honored end to end: a leg's transit minutes and
 * walk minutes are separate facts everywhere — summed only into their own
 * totals, never into one blurred combined duration.
 *
 * The wire carries legs as one mode per segment between consecutive stops;
 * the per-stop inbound leg therefore aggregates the consecutive segments on
 * that hop by mode (a multi-transfer train hop is still one hop), keeping
 * transit and walk minutes separate while folding.
 */

import type { Itinerary, Point, TimedStop, TransitLeg } from "@animichi/contract";
import type { SavedRouteTimetableData, TimetableLeg, TimetableStop } from "./types";

type LegMinutes = Pick<TimetableLeg, "transitMinutes" | "walkMinutes">;

/** Fold one hop's raw wire segments into per-mode minute totals, or
 * undefined when no segment reaches this stop. */
export function foldLegSegments(segments: readonly TransitLeg[]): LegMinutes | undefined {
  if (segments.length === 0) return undefined;
  return segments.reduce<LegMinutes>(
    (total, segment) => segment.mode === "walk"
      ? { ...total, walkMinutes: total.walkMinutes + segment.duration_minutes }
      : { ...total, transitMinutes: total.transitMinutes + segment.duration_minutes },
    { transitMinutes: 0, walkMinutes: 0 },
  );
}

/** The wire legs are segments between consecutive stops in stop order; group
 * them by their destination stop index. A leg list that does not line up with
 * the stops (missing or out-of-order ids) contributes nothing — a partial
 * rendering beats a misattributed one. */
function legConnectsStops(stops: readonly TimedStop[], leg: TransitLeg): boolean {
  return stops.some((stop) => stop.cluster_id === leg.from_id) && stops.some((stop) => stop.cluster_id === leg.to_id);
}

function appendLeg(grouped: Map<string, TransitLeg[]>, leg: TransitLeg): void {
  grouped.set(leg.to_id, [...(grouped.get(leg.to_id) ?? []), leg]);
}

export function legsByArrivalStop(stops: readonly TimedStop[], legs: readonly TransitLeg[]): ReadonlyMap<string, readonly TransitLeg[]> {
  const grouped = new Map<string, TransitLeg[]>();
  for (const leg of legs.filter((leg) => legConnectsStops(stops, leg))) appendLeg(grouped, leg);
  return grouped;
}

function stopBangumiTitles(stop: TimedStop, points: readonly Point[]): readonly string[] {
  const point = points.find((candidate) => candidate.id === stop.cluster_id);
  return point?.title !== undefined && point.title !== "" ? [point.title] : [];
}

/** Collect the distinct Bangumi titles the whole route touches, first-seen order. */
export function routeBangumiTitles(points: readonly Point[]): readonly string[] {
  const titles: string[] = [];
  for (const point of points) {
    if (point.title !== undefined && point.title !== "" && !titles.includes(point.title)) titles.push(point.title);
  }
  return titles;
}

function inboundLegOf(stop: TimedStop, index: number, legs: ReadonlyMap<string, readonly TransitLeg[]>): TimetableLeg | undefined {
  const folded = foldLegSegments(legs.get(stop.cluster_id) ?? []);
  return folded === undefined ? undefined : { ...folded, legIndex: index - 1 };
}

function stopIdentity(stop: TimedStop, index: number, points: readonly Point[]): Pick<TimetableStop, "stopIndex" | "clusterId" | "name" | "bangumiTitles"> {
  return { stopIndex: index, clusterId: stop.cluster_id, name: stop.name, bangumiTitles: stopBangumiTitles(stop, points) };
}

/** The stop's clock window, present only when the planner timed it — the wire
 * always emits it, but a view model never invents times the wire lacks. */
function stopClock(stop: TimedStop): Pick<TimetableStop, "dwellMinutes" | "arrive" | "depart"> {
  return { dwellMinutes: stop.dwell_minutes, arrive: stop.arrive, depart: stop.depart };
}

function toStop(stop: TimedStop, index: number, legs: ReadonlyMap<string, readonly TransitLeg[]>, points: readonly Point[]): TimetableStop {
  return { ...stopIdentity(stop, index, points), ...stopClock(stop), inboundLeg: inboundLegOf(stop, index, legs) };
}

function sumMinutes(stops: readonly TimetableStop[], read: (leg: TimetableLeg) => number): number {
  return stops.reduce((total, stop) => total + (stop.inboundLeg === undefined ? 0 : read(stop.inboundLeg)), 0);
}

/** Project the wire itinerary plus its owning route into the immutable
 * timetable view model. Stop order is the itinerary's walking order. */
function projectStops(itinerary: Itinerary): readonly TimetableStop[] {
  const legs = legsByArrivalStop(itinerary.timed_itinerary.stops, itinerary.timed_itinerary.legs);
  return itinerary.timed_itinerary.stops.map((stop, index) => toStop(stop, index, legs, itinerary.ordered_points));
}

function totalDwellOf(stops: readonly TimetableStop[]): number {
  return stops.reduce((total, stop) => total + stop.dwellMinutes, 0);
}

function timetableTotals(stops: readonly TimetableStop[]): Pick<SavedRouteTimetableData, "totalTransitMinutes" | "totalWalkMinutes" | "totalDwellMinutes"> {
  return {
    totalTransitMinutes: sumMinutes(stops, (leg) => leg.transitMinutes),
    totalWalkMinutes: sumMinutes(stops, (leg) => leg.walkMinutes),
    totalDwellMinutes: totalDwellOf(stops),
  };
}

export function projectTimetable(
  route: { readonly id: string; readonly title: string; readonly status: string },
  itinerary: Itinerary,
): SavedRouteTimetableData {
  const stops = projectStops(itinerary);
  const identity = { routeId: route.id, title: route.title };
  return { ...identity, bangumiTitles: routeBangumiTitles(itinerary.ordered_points), stops, ...timetableTotals(stops) };
}
