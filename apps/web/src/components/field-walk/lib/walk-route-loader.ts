/**
 * `loadRoute` — the narrow seam the walk controller uses to hydrate
 * `/walk/<saved-route-id>`: load the owned saved route through the Users +
 * Route-Planning readers (the walk-owned composition in
 * `load-route-detail.ts` — the legacy feature module it once shared is
 * retired), project
 * its ordered points into walk clusters, and — once loaded online — persist
 * a route-keyed snapshot so the mountain offline reload still shows the
 * stops. On any failure (offline, unauthorized, unknown id) the snapshot is
 * the fallback; `undefined` means the seam has nothing for this route and
 * the guest-draft path takes over.
 *
 * The seam and its small stores live here so `/walk/$id` never reaches for a
 * barrel that would drag `@animichi/contract` or the platform into the root
 * landing preload graph.
 */

import type { Itinerary } from "@animichi/contract";
import type { WalkRouteReadPort } from "./load-route-detail";
import { loadOwnedRouteDetail } from "./load-route-detail";
import type { PointClusterView } from "../../../features/itinerary-session/contract";
import { parseSeedClusters } from "./walk-ledger";
import { readWalkSnapshot, writeWalkSnapshot } from "../../../lib/walk/walk-snapshot-storage";

/** A saved-route load result: the clusters the walk renders. */
export interface WalkRoutePayload {
  readonly title: string;
  readonly clusters: readonly PointClusterView[];
}

/** The narrow dependency the controller consumes: nothing for a route id is
 * `undefined`, never a throw — hydration must never wedge on a network. */
export type WalkRouteLoader = (routeId: string) => Promise<WalkRoutePayload | undefined>;

/** Key-value persistence of one route's offline snapshot, keyed by route id. */
export interface WalkSnapshotStore {
  read(routeId: string): string | undefined;
  write(routeId: string, clustersJson: string): void;
}

const ZERO_DURATION = { transitMinutes: 0, walkMinutes: 0, dwellMinutes: 0 } as const;

/** Production snapshot persistence over the named storage adapter. */
export function browserWalkSnapshotStore(): WalkSnapshotStore {
  return {
    read: (routeId) => readWalkSnapshot(routeId),
    write: (routeId, clustersJson) => { writeWalkSnapshot(routeId, clustersJson); },
  };
}

/** In-memory snapshot store for tests and stories. */
export function memoryWalkSnapshotStore(): WalkSnapshotStore {
  const entries = new Map<string, string>();
  return {
    read: (routeId) => entries.get(routeId),
    write: (routeId, clustersJson) => { entries.set(routeId, clustersJson); },
  };
}

/* One saved route's ordered points become one walking cluster per point:
 * the walk switcher steps stops, never the timed detail — `groupId` carries
 * the point id so the projection is total and order-preserving. */
export function clustersOfItinerary(itinerary: Itinerary): readonly PointClusterView[] {
  return itinerary.ordered_points.map((point) => ({
    groupId: `walk-${point.id}`,
    anchorPoint: point,
    memberPoints: [point],
    swapCandidates: [],
    duration: { ...ZERO_DURATION },
  }));
}

/** Compose the loader over the owned read port and the snapshot store. */
export function createWalkRouteLoader(port: WalkRouteReadPort, snapshots: WalkSnapshotStore): WalkRouteLoader {
  return async (routeId) => {
    const detail = await loadDetailSafely(port, routeId);
    if (detail === undefined) return snapshotPayload(snapshots, routeId);
    snapshots.write(routeId, JSON.stringify(clustersOfItinerary(detail.itinerary)));
    return { title: detail.title, clusters: clustersOfItinerary(detail.itinerary) };
  };
}

async function loadDetailSafely(port: WalkRouteReadPort, routeId: string) {
  try {
    return await loadOwnedRouteDetail(port, routeId);
  } catch {
    return undefined;
  }
}

/* The offline reload: the last online load persisted exactly these stops,
 * so the mountain walk survives a refresh without a byte of connectivity. */
function snapshotPayload(snapshots: WalkSnapshotStore, routeId: string): WalkRoutePayload | undefined {
  const raw = snapshots.read(routeId);
  if (raw === undefined) return undefined;
  return { title: "", clusters: parseSnapshotClusters(raw) };
}

function parseSnapshotClusters(raw: string): readonly PointClusterView[] {
  return parseSeedClusters(raw);
}
