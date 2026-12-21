/**
 * CatalogItineraryPlanner — the one deep module that owns v2 guest Itinerary
 * planning end to end: bounded 50-Point input, 15-meter co-location groups,
 * at most 6 curated stops, at most 3 swap candidates per stop, and a separate
 * transit/walk/dwell minute split per stop and for the whole draft.
 *
 * Deterministic group identity is preserved from the legacy clustering kernel:
 * every `groupId`/`anchorPointId` is the alphabetically-first member Point id
 * (`clusterId`), and the nearest-neighbor ordering keys on that same id.
 *
 * Pure domain logic: no I/O, no DB, no zod. The application and HTTP layers
 * validate the wire request and load Points before calling the planner.
 */

import type { LocationCluster } from "../clustering/cluster";
import { clusterByLocation } from "../clustering/cluster";
import { haversine } from "../geo";
import type { Origin, Pacing, Point } from "../../types";
import { computeDwellMinutes, orderNearestNeighbor } from "./plan";

/** A guest Itinerary carries at most this many Points across every group. */
export const MAX_ITINERARY_POINTS = 50;
/** The curated Stage renders at most this many anchor stops at once. */
export const CURATED_STOP_LIMIT = 6;
/** Two Points closer than this many meters colocate into one stop group. */
export const COLOCATION_RADIUS_METERS = 15;
/** A stop group offers at most this many alternate Points to swap in. */
export const MAX_SWAP_CANDIDATES = 3;

/** The legacy clustering kernel is strict `<`; the v2 contract promises `<=`. */
const COLOCATION_EPSILON_METERS = 1e-6;
const WALKABLE_LEG_MAX_METERS = 1_500;
const WALKING_SPEED_M_PER_MIN = 80;
const TRANSIT_SPEED_M_PER_MIN = 500;
const WALK_DETOUR_COEFFICIENT = 1.3;
const LEG_BUFFERS: Readonly<Record<Pacing, number>> = { chill: 1.2, normal: 1, packed: 0.8 };

/** How one stop or the whole draft spends its time, in whole minutes. */
export interface CatalogDurationSplit {
  readonly transitMinutes: number;
  readonly walkMinutes: number;
  readonly dwellMinutes: number;
}

/** One colocated stop group with its anchor and bounded swap candidates. */
export interface CatalogCoLocatedStopGroup {
  readonly groupId: string;
  readonly anchorPointId: string;
  readonly points: Point[];
  readonly swapCandidates: Point[];
}

/** One curated stop: its colocated group plus the duration split around it. */
export interface CatalogCuratedStop {
  readonly group: CatalogCoLocatedStopGroup;
  readonly duration: CatalogDurationSplit;
}

/** The curated v2 guest Itinerary draft, structurally matching the wire part. */
export interface CatalogItineraryDraft {
  readonly type: "itinerary_draft";
  readonly draftId: string;
  readonly stops: CatalogCuratedStop[];
  readonly duration: CatalogDurationSplit;
  readonly totalPointCount: number;
}

/** Inputs for one guest Itinerary plan. `pointIds` selects and orders the Points. */
export interface CatalogItineraryPlanInput {
  readonly draftId: string;
  readonly points: readonly Point[];
  readonly pointIds?: readonly string[];
  readonly origin?: Origin;
  readonly pacing?: Pacing;
}

/** The host's answer to swapping one stop's anchor for a swap candidate. */
export type CatalogSwapResult =
  | { readonly outcome: "swapped"; readonly group: CatalogCoLocatedStopGroup; readonly undoToken: string }
  | { readonly outcome: "rejected"; readonly reason: "not_a_candidate" };

/** The planning outcome: a bounded draft, or an explicit no-known-points refusal. */
export type CatalogItineraryPlanOutcome =
  | { readonly kind: "planned"; readonly draft: CatalogItineraryDraft }
  | { readonly kind: "no_known_points"; readonly missingPointIds: readonly string[] };

/** v2 guest Itinerary planner. Stateless: every call is deterministic in its input. */
export class CatalogItineraryPlanner {
  /** Plan a curated, bounded v2 guest Itinerary draft from already-loaded Points. */
  plan(input: CatalogItineraryPlanInput): CatalogItineraryPlanOutcome {
    const selected = selectPoints(input.points, input.pointIds);
    if (selected.length === 0) return noKnownPoints(input);
    const clusters = clusterByLocation(selected, COLOCATION_RADIUS_METERS + COLOCATION_EPSILON_METERS);
    const ordered = orderNearestNeighbor(clusters, coordinateOrigin(input.origin));
    const stops = buildStops(ordered.slice(0, CURATED_STOP_LIMIT), input.pacing ?? "normal");
    const draft: CatalogItineraryDraft = {
      type: "itinerary_draft",
      draftId: input.draftId,
      stops,
      duration: sumDurations(stops),
      totalPointCount: selected.length,
    };
    return { kind: "planned", draft };
  }

  /** Swap a stop group's anchor for one of its bounded swap candidates. */
  swapStop(sessionId: string, group: CatalogCoLocatedStopGroup, replacementPointId: string): CatalogSwapResult {
    const replacement = group.swapCandidates.find((point) => point.id === replacementPointId);
    if (replacement === undefined) return { outcome: "rejected", reason: "not_a_candidate" };
    const oldAnchor = group.points.find((point) => point.id === group.anchorPointId);
    const remaining = group.swapCandidates.filter((point) => point.id !== replacementPointId);
    const swapCandidates = [oldAnchor, ...remaining].filter(isPoint).slice(0, MAX_SWAP_CANDIDATES);
    return {
      outcome: "swapped",
      group: { ...group, anchorPointId: replacement.id, swapCandidates },
      undoToken: `${sessionId}:${group.groupId}:${replacementPointId}`,
    };
  }
}

function isPoint(point: Point | undefined): point is Point {
  return point !== undefined;
}

/** Filter/order by requested ids, dedupe by id, and bound the total to 50. */
function selectPoints(points: readonly Point[], pointIds: readonly string[] | undefined): Point[] {
  if (pointIds === undefined) return uniqueById(points).slice(0, MAX_ITINERARY_POINTS);
  const byId = new Map(points.map((point) => [point.id, point]));
  return uniqueById(pointIds.flatMap((id) => {
    const point = byId.get(id);
    return point === undefined ? [] : [point];
  })).slice(0, MAX_ITINERARY_POINTS);
}

function uniqueById(points: readonly Point[]): Point[] {
  const byId = new Map<string, Point>();
  for (const point of points) if (!byId.has(point.id)) byId.set(point.id, point);
  return [...byId.values()];
}

function coordinateOrigin(origin: Origin | undefined): { lat: number; lng: number } | undefined {
  return typeof origin === "object" ? origin : undefined;
}

function noKnownPoints(input: CatalogItineraryPlanInput): CatalogItineraryPlanOutcome {
  return { kind: "no_known_points", missingPointIds: missingPointIdsOf(input.points, input.pointIds) };
}

function missingPointIdsOf(points: readonly Point[], pointIds: readonly string[] | undefined): string[] {
  if (pointIds === undefined) return [];
  const known = new Set(points.map((point) => point.id));
  return [...new Set(pointIds)].filter((id) => !known.has(id));
}

function buildStops(clusters: readonly LocationCluster<Point>[], pacing: Pacing): CatalogCuratedStop[] {
  return clusters.map((cluster, index) => buildStop(clusters[index - 1], cluster, pacing));
}

function buildStop(previous: LocationCluster<Point> | undefined, cluster: LocationCluster<Point>, pacing: Pacing): CatalogCuratedStop {
  const group = buildGroup(cluster);
  const travel = previous === undefined ? zeroTravel() : legSplit(previous, cluster, pacing);
  const duration = { ...travel, dwellMinutes: computeDwellMinutes(cluster.photoCount, pacing) };
  return { group, duration };
}

function buildGroup(cluster: LocationCluster<Point>): CatalogCoLocatedStopGroup {
  const anchor = cluster.points.reduce(firstAlphabetically);
  const swapCandidates = cluster.points
    .filter((point) => point.id !== anchor.id)
    .sort(byDistanceTo(anchor))
    .slice(0, MAX_SWAP_CANDIDATES);
  return { groupId: cluster.clusterId, anchorPointId: anchor.id, points: cluster.points, swapCandidates };
}

function firstAlphabetically(first: Point, point: Point): Point {
  return point.id.localeCompare(first.id) < 0 ? point : first;
}


function byDistanceTo(anchor: Point): (left: Point, right: Point) => number {
  return (left, right) => {
    const leftDistance = haversine(anchor.latitude, anchor.longitude, left.latitude, left.longitude);
    const rightDistance = haversine(anchor.latitude, anchor.longitude, right.latitude, right.longitude);
    if (Math.abs(leftDistance - rightDistance) < 1e-9) return left.id.localeCompare(right.id);
    return leftDistance - rightDistance;
  };
}

/** One leg's time split: everything within walking range is a walk, anything
 * beyond it is a transit ride — one mode per hop, exactly as the v2 contract
 * promises. Exported for the timed-itinerary leg builder in `plan.ts`, which
 * renders the same hop reality on the wire's leg mode. */
export function legSplit(from: LocationCluster, to: LocationCluster, pacing: Pacing): Omit<CatalogDurationSplit, "dwellMinutes"> {
  const distance = haversine(from.centerLat, from.centerLng, to.centerLat, to.centerLng);
  const buffer = LEG_BUFFERS[pacing];
  if (distance <= WALKABLE_LEG_MAX_METERS) {
    return { transitMinutes: 0, walkMinutes: Math.max(1, Math.round(distance * WALK_DETOUR_COEFFICIENT / WALKING_SPEED_M_PER_MIN * buffer)) };
  }
  return { transitMinutes: Math.max(1, Math.round(distance / TRANSIT_SPEED_M_PER_MIN * buffer)), walkMinutes: 0 };
}

function sumDurations(stops: readonly CatalogCuratedStop[]): CatalogDurationSplit {
  return stops.reduce((total, stop) => ({
    transitMinutes: total.transitMinutes + stop.duration.transitMinutes,
    walkMinutes: total.walkMinutes + stop.duration.walkMinutes,
    dwellMinutes: total.dwellMinutes + stop.duration.dwellMinutes,
  }), zeroDuration());
}

function zeroDuration(): CatalogDurationSplit {
  return { transitMinutes: 0, walkMinutes: 0, dwellMinutes: 0 };
}

function zeroTravel(): Omit<CatalogDurationSplit, "dwellMinutes"> {
  return { transitMinutes: 0, walkMinutes: 0 };
}
