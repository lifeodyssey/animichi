/**
 * Session curation rules hidden behind the itinerary-session seam: 15-meter
 * co-location grouping, the 6-stop cap, the 50-Point cap and the ≤3 swap
 * candidates rule. Everything is pure and deterministic.
 */

import {
  COLOCATION_RADIUS_METERS,
  CURATED_STOP_LIMIT,
  MAX_ITINERARY_POINTS,
  MAX_SWAP_CANDIDATES,
  type DurationSplit,
  type Point,
} from "@animichi/contract";
import type { PointClusterView } from "./contract";

const ZERO_DURATION: DurationSplit = { transitMinutes: 0, walkMinutes: 0, dwellMinutes: 0 };
const EARTH_RADIUS_M = 6_371_000;

interface BoundState {
  remaining: number;
  readonly bounded: PointClusterView[];
}

/** Bound clusters to 6 stops and 50 Points, keeping anchors inside their groups. */
export function curateClusters(clusters: readonly PointClusterView[]): PointClusterView[] {
  const state: BoundState = { remaining: MAX_ITINERARY_POINTS, bounded: [] };
  for (const cluster of clusters.slice(0, CURATED_STOP_LIMIT)) addBounded(state, cluster);
  return state.bounded;
}

function addBounded(state: BoundState, cluster: PointClusterView): void {
  if (state.remaining < 1) return;
  const next = boundCluster(cluster, state.remaining);
  state.bounded.push(next.cluster);
  state.remaining -= next.pointCount;
}

/** Group Points within 15m into deterministic anchor/member clusters. */
export function colocatePoints(
  points: readonly Point[],
  radiusMeters: number = COLOCATION_RADIUS_METERS,
): PointClusterView[] {
  const unique = uniquePoints(points).slice(0, MAX_ITINERARY_POINTS);
  return clustersFromGroups(groupByRadius(unique, radiusMeters));
}

function boundCluster(
  cluster: PointClusterView,
  remaining: number,
): { readonly cluster: PointClusterView; readonly pointCount: number } {
  const memberPoints = cluster.memberPoints.slice(0, remaining - 1);
  const swapCandidates = boundedCandidates(cluster.swapCandidates, cluster.anchorPoint);
  return { cluster: { ...cluster, memberPoints, swapCandidates }, pointCount: 1 + memberPoints.length };
}

function boundedCandidates(candidates: readonly Point[], anchor: Point): Point[] {
  const seen = new Set<string>([anchor.id]);
  return candidates.filter((candidate) => admitCandidate(candidate, seen)).slice(0, MAX_SWAP_CANDIDATES);
}

function admitCandidate(candidate: Point, seen: Set<string>): boolean {
  if (seen.has(candidate.id)) return false;
  seen.add(candidate.id);
  return true;
}

function uniquePoints(points: readonly Point[]): Point[] {
  const byId = new Map<string, Point>();
  for (const point of points) if (!byId.has(point.id)) byId.set(point.id, point);
  return [...byId.values()];
}

function groupByRadius(points: readonly Point[], radiusMeters: number): PointGroup[] {
  const groups = new UnionFind(points.length);
  for (const [left, source] of points.entries()) joinNearby(points, source, left, radiusMeters, groups);
  return collectGroups(points, groups);
}

function joinNearby(points: readonly Point[], source: Point, left: number, radiusMeters: number, groups: UnionFind): void {
  for (const [right, target] of points.entries()) {
    if (right > left && distanceMeters(source, target) <= radiusMeters) groups.union(left, right);
  }
}

type PointGroup = [Point, ...Point[]];

function collectGroups(points: readonly Point[], groups: UnionFind): PointGroup[] {
  const byRoot = new Map<number, PointGroup>();
  points.forEach((point, index) => {
    const root = groups.find(index);
    const bucket = byRoot.get(root);
    if (bucket === undefined) byRoot.set(root, [point]);
    else bucket.push(point);
  });
  return [...byRoot.values()];
}

function clustersFromGroups(groups: readonly PointGroup[]): PointClusterView[] {
  return groups.map(clusterFromGroup).sort((left, right) => left.groupId.localeCompare(right.groupId));
}

function clusterFromGroup(group: PointGroup): PointClusterView {
  const [first] = group;
  let anchorPoint = first;
  for (const point of group) if (point.id < anchorPoint.id) anchorPoint = point;
  const memberPoints = group.filter((point) => point.id !== anchorPoint.id);
  const swapCandidates = memberPoints.sort(byDistanceThenId(anchorPoint)).slice(0, MAX_SWAP_CANDIDATES);
  return { groupId: anchorPoint.id, anchorPoint, memberPoints, swapCandidates, duration: ZERO_DURATION };
}

function byDistanceThenId(anchor: Point): (left: Point, right: Point) => number {
  return (left, right) => {
    const difference = distanceMeters(anchor, left) - distanceMeters(anchor, right);
    return Math.abs(difference) < 1e-9 ? left.id.localeCompare(right.id) : difference;
  };
}

function distanceMeters(left: Point, right: Point): number {
  const lat1 = radians(left.latitude);
  const lat2 = radians(right.latitude);
  const dLat = radians(right.latitude - left.latitude);
  const dLng = radians(right.longitude - left.longitude);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a));
}

function radians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

class UnionFind {
  private readonly parents: DataView;
  private readonly ranks: DataView;

  constructor(size: number) {
    const buffer = new ArrayBuffer(size * 8);
    this.parents = new DataView(buffer, 0, size * 4);
    this.ranks = new DataView(buffer, size * 4, size * 4);
    for (let index = 0; index < size; index += 1) this.parents.setInt32(index * 4, index);
  }

  find(index: number): number {
    const parent = this.parents.getInt32(index * 4);
    if (parent === index) return index;
    const root = this.find(parent);
    this.parents.setInt32(index * 4, root);
    return root;
  }

  union(left: number, right: number): void {
    const leftRoot = this.find(left);
    const rightRoot = this.find(right);
    if (leftRoot === rightRoot) return;
    if (this.rank(leftRoot) < this.rank(rightRoot)) this.parents.setInt32(leftRoot * 4, rightRoot);
    else this.link(leftRoot, rightRoot);
  }

  private link(leftRoot: number, rightRoot: number): void {
    this.parents.setInt32(rightRoot * 4, leftRoot);
    if (this.rank(leftRoot) === this.rank(rightRoot)) this.ranks.setInt32(leftRoot * 4, this.rank(leftRoot) + 1);
  }

  private rank(index: number): number {
    return this.ranks.getInt32(index * 4);
  }
}
