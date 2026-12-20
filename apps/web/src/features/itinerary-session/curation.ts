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
  if (next === undefined) return;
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
): { readonly cluster: PointClusterView; readonly pointCount: number } | undefined {
  if (remaining < 1) return undefined;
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

function groupByRadius(points: readonly Point[], radiusMeters: number): Point[][] {
  const groups = new UnionFind(points.length);
  for (let left = 0; left < points.length; left += 1) joinNearby(points, left, radiusMeters, groups);
  return collectGroups(points, groups);
}

function joinNearby(points: readonly Point[], left: number, radiusMeters: number, groups: UnionFind): void {
  const source = points[left];
  if (source === undefined) return;
  for (let right = left + 1; right < points.length; right += 1) {
    const target = points[right];
    if (target !== undefined && distanceMeters(source, target) <= radiusMeters) groups.union(left, right);
  }
}

function collectGroups(points: readonly Point[], groups: UnionFind): Point[][] {
  const byRoot = new Map<number, Point[]>();
  points.forEach((point, index) => {
    const root = groups.find(index);
    const bucket = byRoot.get(root);
    if (bucket === undefined) byRoot.set(root, [point]);
    else bucket.push(point);
  });
  return [...byRoot.values()];
}

function clustersFromGroups(groups: readonly Point[][]): PointClusterView[] {
  return groups.map(clusterFromGroup).sort((left, right) => left.groupId.localeCompare(right.groupId));
}

function clusterFromGroup(group: readonly Point[]): PointClusterView {
  const anchorPoint = alphabeticallyFirst(group);
  if (anchorPoint === undefined) throw new Error("cannot build a cluster from no Points");
  const memberPoints = group.filter((point) => point.id !== anchorPoint.id);
  const swapCandidates = memberPoints.sort(byDistanceThenId(anchorPoint)).slice(0, MAX_SWAP_CANDIDATES);
  return { groupId: anchorPoint.id, anchorPoint, memberPoints, swapCandidates, duration: ZERO_DURATION };
}

function alphabeticallyFirst(points: readonly Point[]): Point | undefined {
  return points.reduce<Point | undefined>((first, point) => (first === undefined || point.id < first.id ? point : first), undefined);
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
  private readonly parents: number[];
  private readonly ranks: number[];

  constructor(size: number) {
    this.parents = Array.from({ length: size }, (_, index) => index);
    this.ranks = Array.from({ length: size }, () => 0);
  }

  find(index: number): number {
    const parent = this.parents[index] ?? index;
    if (parent === index) return index;
    const root = this.find(parent);
    this.parents[index] = root;
    return root;
  }

  union(left: number, right: number): void {
    const leftRoot = this.find(left);
    const rightRoot = this.find(right);
    if (leftRoot === rightRoot) return;
    if ((this.ranks[leftRoot] ?? 0) < (this.ranks[rightRoot] ?? 0)) this.parents[leftRoot] = rightRoot;
    else this.link(leftRoot, rightRoot);
  }

  private link(leftRoot: number, rightRoot: number): void {
    this.parents[rightRoot] = leftRoot;
    if ((this.ranks[leftRoot] ?? 0) === (this.ranks[rightRoot] ?? 0)) this.ranks[leftRoot] = (this.ranks[leftRoot] ?? 0) + 1;
  }
}
