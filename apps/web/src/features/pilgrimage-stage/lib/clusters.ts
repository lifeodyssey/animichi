/**
 * Pure cluster helpers — the flat, ordered view of every Point inside the
 * Session's colocated clusters. No mutation, no React, no host IO.
 */

import type { Point } from "@animichi/contract";
import type { MapBoundsTarget, MapFocusTarget } from "../../../platform/ports";
import type { PointClusterView } from "../../itinerary-session/contract";
import {
  BOUNDS_PADDING_RATIO,
  HUE_CIRCLE_DEGREES,
  HUE_HASH_MULTIPLIER,
  MIN_BOUNDS_HALF_SPAN_DEGREES,
  POINT_FOCUS_ZOOM,
} from "./constants";

/** Every Point of every cluster, anchors first inside each cluster, in stop order. */
export function collectClusterPoints(clusters: readonly PointClusterView[]): readonly Point[] {
  return clusters.flatMap((cluster) => cluster.memberPoints);
}

/** One index per distinct Point id — duplicates inside a cluster list once. */
export function distinctClusterPoints(clusters: readonly PointClusterView[]): readonly Point[] {
  const seen = new Set<string>();
  return collectClusterPoints(clusters).filter((point) => {
    if (seen.has(point.id)) return false;
    seen.add(point.id);
    return true;
  });
}

/** The map focus target for one Point: its coordinate at the standing zoom. */
export function focusTargetFor(point: Point): MapFocusTarget {
  return { center: [point.longitude, point.latitude], zoom: POINT_FOCUS_ZOOM };
}

function paddedSpan(minimum: number, maximum: number): readonly [center: number, half: number] {
  const span = Math.max((maximum - minimum) * (1 + BOUNDS_PADDING_RATIO * 2), MIN_BOUNDS_HALF_SPAN_DEGREES * 2);
  return [(minimum + maximum) / 2, span / 2];
}

/** The padded bounding box of every Point, or undefined when there are none. */
export function boundsOfPoints(points: readonly Point[]): MapBoundsTarget | undefined {
  if (points.length === 0) return undefined;
  const longitudes = points.map((point) => point.longitude);
  const latitudes = points.map((point) => point.latitude);
  const [centerLng, halfLng] = paddedSpan(Math.min(...longitudes), Math.max(...longitudes));
  const [centerLat, halfLat] = paddedSpan(Math.min(...latitudes), Math.max(...latitudes));
  return { west: centerLng - halfLng, south: centerLat - halfLat, east: centerLng + halfLng, north: centerLat + halfLat };
}

/** The Bangumi badge text: the work title when one is known, else the first glyphs of the id — never a raw opaque id. */
export function bangumiLabelOf(point: Point): string {
  if (point.title !== undefined && point.title !== "") return point.title;
  return point.bangumi_id.slice(0, 8);
}

/** Deterministic Bangumi hue in degrees — the same Bangumi id always hues alike. */
export function bangumiHueOf(bangumiId: string): number {
  let hash = 0;
  for (const char of bangumiId) hash = (hash * HUE_HASH_MULTIPLIER + char.charCodeAt(0)) % HUE_CIRCLE_DEGREES;
  return hash;
}
