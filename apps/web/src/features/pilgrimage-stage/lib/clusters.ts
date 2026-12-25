/**
 * Pure cluster helpers — the flat, ordered view of every Point inside the
 * Session's colocated clusters. No mutation, no React, no host IO.
 */

import type { Point } from "@animichi/contract";
import type { MapBoundsTarget, MapFocusTarget } from "../../../platform/ports";
import type { PointClusterView } from "../../itinerary-session/contract";
import {
  BOUNDS_PADDING_RATIO,
  CURATED_STOP_LIMIT,
  HUE_CIRCLE_DEGREES,
  HUE_HASH_MULTIPLIER,
  MIN_BOUNDS_HALF_SPAN_DEGREES,
  POINT_FOCUS_ZOOM,
} from "./constants";

/* The real ItinerarySession puts the primary stop ONLY in `anchorPoint` and
 * the other co-located points in `memberPoints` — a single-point stop carries
 * `memberPoints: []`. This helper is the one honest read of the pair: the
 * anchor first, then every member, deduplicated by id so it is correct both
 * for the real session shape and defensively for any caller that includes
 * the anchor inside memberPoints. */
export function clusterDistinctPoints(cluster: PointClusterView): readonly Point[] {
  return [cluster.anchorPoint, ...cluster.memberPoints.filter((point) => point.id !== cluster.anchorPoint.id)];
}

/** Every Point of every cluster, anchors first inside each cluster, in stop order. */
export function collectClusterPoints(clusters: readonly PointClusterView[]): readonly Point[] {
  return clusters.flatMap((cluster) => clusterDistinctPoints(cluster));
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

/** Asymmetric reserved fractions for a floating overlay (the Act 2 postcard):
 * pins stay in the upper-left visible zone, never behind the card. */
export interface SchematicInset {
  readonly left?: number;
  readonly top?: number;
  readonly right?: number;
  readonly bottom?: number;
}

function schematicCellOf(point: Point, bounds: NonNullable<ReturnType<typeof boundsOfPoints>>, inset: SchematicInset | undefined): readonly [x: number, y: number] {
  const margins = { left: SCHEMATIC_MARGIN_RATIO, top: SCHEMATIC_MARGIN_RATIO, right: SCHEMATIC_MARGIN_RATIO, bottom: SCHEMATIC_MARGIN_RATIO, ...inset };
  const width = Math.max(bounds.east - bounds.west, MIN_BOUNDS_HALF_SPAN_DEGREES), height = Math.max(bounds.north - bounds.south, MIN_BOUNDS_HALF_SPAN_DEGREES);
  const x = (point.longitude - bounds.west) / width, y = 1 - (point.latitude - bounds.south) / height;
  const usableW = Math.max(0.05, 1 - margins.left - margins.right), usableH = Math.max(0.05, 1 - margins.top - margins.bottom);
  return [margins.left + usableW * x, margins.top + usableH * y];
}

/** Normalized center separation under which two schematic pin circles would
 * visually overlap, per axis: the pin diameter is 52 user units on the
 * 1000×600 cartography frame (0.052 horizontally, ≈0.087 vertically), plus a
 * small margin — so a true visual collision always merges into the honest
 * stop-run badge, whatever aspect the pane renders at. */
const SCHEMATIC_OVERLAP_SEMIAXIS_X = 0.06;
const SCHEMATIC_OVERLAP_SEMIAXIS_Y = 0.1;

/** A schematic marker: its normalized center and the readable stop-order label it carries. */
export type SchematicMarkerView = Readonly<{
  x: number;
  y: number;
  label: string;
}>;

/* One merging group: the actual sorted 1-based stop indices it carries (never
 * a contiguous assumption — gaps format honestly as separate runs) plus the
 * exact weighted centroid across every member position. */
interface SchematicGroup {
  indices: number[];
  sumX: number;
  sumY: number;
}

function groupCentroid(group: SchematicGroup): readonly [x: number, y: number] {
  return [group.sumX / group.indices.length, group.sumY / group.indices.length];
}

function schematicEllipticalDistance(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot((ax - bx) / SCHEMATIC_OVERLAP_SEMIAXIS_X, (ay - by) / SCHEMATIC_OVERLAP_SEMIAXIS_Y);
}

function groupOverlapsCell(group: SchematicGroup, x: number, y: number): boolean {
  const [cx, cy] = groupCentroid(group);
  return schematicEllipticalDistance(cx, cy, x, y) < 1;
}

function mergeSchematicGroups(host: SchematicGroup, guest: SchematicGroup): void {
  host.indices = [...host.indices, ...guest.indices].sort((a, b) => a - b);
  host.sumX += guest.sumX;
  host.sumY += guest.sumY;
}

function overlappingPair(groups: SchematicGroup[]): readonly [host: SchematicGroup, guest: SchematicGroup] | undefined {
  for (const [index, host] of groups.entries()) {
    const guest = groups.slice(index + 1).find((candidate) => groupOverlapsCell(host, groupCentroid(candidate)[0], groupCentroid(candidate)[1]));
    if (guest !== undefined) return [host, guest];
  }
  return undefined;
}

function mergeOneOverlap(groups: SchematicGroup[]): boolean {
  const pair = overlappingPair(groups);
  if (pair === undefined) return false;
  mergeSchematicGroups(pair[0], pair[1]);
  groups.splice(groups.indexOf(pair[1]), 1);
  return true;
}

/* Cluster merging converges until no two group centroids sit inside the
 * overlap radius — a greedy first pass can drift centroids toward each other,
 * so the fixpoint pass is the invariant-keeping one. */
function convergeSchematicGroups(groups: SchematicGroup[]): void {
  while (mergeOneOverlap(groups)) {
    // each merge strictly shrinks the group count, so convergence is guaranteed
  }
}

function assignSchematicGroup(groups: SchematicGroup[], x: number, y: number, stopIndex: number): void {
  const host = groups.find((group) => groupOverlapsCell(group, x, y));
  if (host === undefined) {
    groups.push({ indices: [stopIndex], sumX: x, sumY: y });
    return;
  }
  mergeSchematicGroups(host, { indices: [stopIndex], sumX: x, sumY: y });
}

function runContinues(sortedIndices: readonly number[], end: number): boolean {
  const current = sortedIndices[end];
  const next = sortedIndices[end + 1];
  return current !== undefined && next !== undefined && next === current + 1;
}

function runEndOf(sortedIndices: readonly number[], startAt: number): number {
  let end = startAt;
  while (runContinues(sortedIndices, end)) end += 1;
  return end;
}

function schematicRunsOf(sortedIndices: readonly number[]): string[] {
  const runs: string[] = [];
  for (let at = 0; at < sortedIndices.length; at += 1) {
    const end = runEndOf(sortedIndices, at);
    runs.push(end === at ? String(sortedIndices[at]) : `${String(sortedIndices[at])}–${String(sortedIndices[end])}`);
    at = end;
  }
  return runs;
}

/* The honest stop label: contiguous indices collapse into one span run,
 * gaps format as separate comma-joined runs — never a duplicated, missing,
 * or wrongly-contiguous stop number. */
function schematicLabelOf(group: SchematicGroup): string {
  return schematicRunsOf(group.indices).join(",");
}

function schematicMarkerOf(group: SchematicGroup): SchematicMarkerView {
  const [x, y] = groupCentroid(group);
  return { x, y, label: schematicLabelOf(group) };
}

/* Only the first CURATED_STOP_LIMIT points are plotted, and the pane bounds
 * are computed on exactly those plotted points — omitted tail points can
 * never crush the plotted pins into a corner. Pins that would overlap merge
 * into one badge carrying their honest stop runs; isolated pins keep their
 * own stop number. The padding matches the map bounds, so a marker can never
 * escape the pane. */
function groupedSchematicMarkers(plotted: readonly Point[], bounds: NonNullable<ReturnType<typeof boundsOfPoints>>, inset: SchematicInset | undefined): SchematicGroup[] {
  const groups: SchematicGroup[] = [];
  plotted.forEach((point, index) => {
    const [x, y] = schematicCellOf(point, bounds, inset);
    assignSchematicGroup(groups, x, y, index + 1);
  });
  convergeSchematicGroups(groups);
  return groups;
}

/** The badge label a 1-based stop number lands in: single digits match
 * exactly, merged runs match their `a–b` span, comma-separated runs each.
 * Exported for the two pin renderers that must highlight the marker a
 * selection actually lives in rather than its raw unmerged index. */
export function stopInBadge(label: string, stop: number): boolean {
  return label.split(",").some((run) => {
    const [head, tail] = run.split("–").map(Number);
    return head !== undefined && stop >= head && stop <= (tail ?? head);
  });
}

/* A merged stop-run badge carries every stop number in its label, so the
 * active lookup reads the selection's 1-based stop position against the
 * badge label — merged or not, the selected stop's pin is the one that
 * lights up. No selection lights the first marker; an unknown id lights
 * nothing. */
export function activeMarkerIndexOf(markers: readonly SchematicMarkerView[], points: readonly Point[], selectedPointId: string | undefined): number {
  if (selectedPointId === undefined) return 0;
  const stop = points.findIndex((point) => point.id === selectedPointId) + 1;
  if (stop === 0) return -1;
  return markers.findIndex((marker) => stopInBadge(marker.label, stop));
}

export function schematicMarkersOf(points: readonly Point[], inset?: SchematicInset): readonly SchematicMarkerView[] {
  const plotted = points.slice(0, CURATED_STOP_LIMIT);
  const bounds = boundsOfPoints(plotted);
  if (bounds === undefined) return [];
  return groupedSchematicMarkers(plotted, bounds, inset).map(schematicMarkerOf);
}
