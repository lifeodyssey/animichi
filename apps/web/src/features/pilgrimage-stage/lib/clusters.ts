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

/** Fraction of the pane the schematic keeps as margin so markers never clip the rounded frame. */
const SCHEMATIC_MARGIN_RATIO = 0.1;

function schematicCellOf(point: Point, bounds: NonNullable<ReturnType<typeof boundsOfPoints>>): readonly [x: number, y: number] {
  const width = Math.max(bounds.east - bounds.west, MIN_BOUNDS_HALF_SPAN_DEGREES);
  const height = Math.max(bounds.north - bounds.south, MIN_BOUNDS_HALF_SPAN_DEGREES);
  const x = (point.longitude - bounds.west) / width;
  const y = 1 - (point.latitude - bounds.south) / height;
  const usable = 1 - SCHEMATIC_MARGIN_RATIO * 2;
  return [SCHEMATIC_MARGIN_RATIO + usable * x, SCHEMATIC_MARGIN_RATIO + usable * y];
}

/** Normalized center distance under which two schematic markers would visually overlap. */
const SCHEMATIC_OVERLAP_RADIUS = 0.05;

/** A schematic marker: its normalized center and the readable stop-order label it carries. */
export type SchematicMarkerView = Readonly<{
  x: number;
  y: number;
  label: string;
}>;

interface SchematicGroup {
  firstIndex: number;
  count: number;
  sumX: number;
  sumY: number;
}

function schematicDistance(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by);
}

function groupOverlapsCell(group: SchematicGroup, x: number, y: number): boolean {
  const size = group.count;
  return schematicDistance(group.sumX / size, group.sumY / size, x, y) < SCHEMATIC_OVERLAP_RADIUS;
}

function assignSchematicGroup(groups: SchematicGroup[], x: number, y: number, index: number): void {
  const host = groups.find((group) => groupOverlapsCell(group, x, y));
  if (host === undefined) {
    groups.push({ firstIndex: index, count: 1, sumX: x, sumY: y });
    return;
  }
  host.count += 1;
  host.sumX += x;
  host.sumY += y;
}

function schematicLabelOf(group: SchematicGroup): string {
  if (group.count === 1) return String(group.firstIndex + 1);
  return `${String(group.firstIndex + 1)}–${String(group.firstIndex + group.count)}`;
}

function schematicMarkerOf(group: SchematicGroup): SchematicMarkerView {
  return { x: group.sumX / group.count, y: group.sumY / group.count, label: schematicLabelOf(group) };
}

/** Clustered schematic markers (0–1 fractions of the pane) of the first
 * curated points, for the zero-mock map preview. Pins that would overlap in
 * the pane merge into one badge carrying their stop-order span ("1–5"), so no
 * pin is ever occluded; isolated pins keep their own stop number. The padding
 * matches the map bounds, so a marker can never escape the pane. */
export function schematicMarkersOf(points: readonly Point[]): readonly SchematicMarkerView[] {
  const bounds = boundsOfPoints(points);
  if (bounds === undefined) return [];
  const groups: SchematicGroup[] = [];
  points.slice(0, 6).forEach((point, index) => {
    const [x, y] = schematicCellOf(point, bounds);
    assignSchematicGroup(groups, x, y, index);
  });
  return groups.map(schematicMarkerOf);
}
