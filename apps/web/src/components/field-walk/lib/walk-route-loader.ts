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
import type { WalkRouteDetail, WalkRouteReadPort } from "./load-route-detail";
import { loadOwnedRouteDetail } from "./load-route-detail";
import type { PointClusterView } from "../../../features/itinerary-session/contract";
import { parseSeedClusters } from "./walk-ledger";
import { readWalkSnapshot, removeWalkSnapshot, writeWalkSnapshot } from "../../../lib/walk/walk-snapshot-storage";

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
  remove(routeId: string): void;
}

const ZERO_DURATION = { transitMinutes: 0, walkMinutes: 0, dwellMinutes: 0 } as const;

/** Production snapshot persistence over the named storage adapter. */
export function browserWalkSnapshotStore(): WalkSnapshotStore {
  return {
    read: (routeId) => readWalkSnapshot(routeId),
    write: (routeId, clustersJson) => { writeWalkSnapshot(routeId, clustersJson); },
    remove: (routeId) => { removeWalkSnapshot(routeId); },
  };
}

/** In-memory snapshot store for tests and stories. */
export function memoryWalkSnapshotStore(): WalkSnapshotStore {
  const entries = new Map<string, string>();
  return {
    read: (routeId) => entries.get(routeId),
    write: (routeId, clustersJson) => { entries.set(routeId, clustersJson); },
    remove: (routeId) => { entries.delete(routeId); },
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

/* The access boundary, verbatim: the cached snapshot is the WALKER'S data,
 * private to the account that loaded it. An authoritative server answer —
 * "this account does not own the route" (a successful read whose selection
 * misses) or an authentication refusal (401/403, UNAUTHORIZED/FORBIDDEN) —
 * means this browser's current session must NEVER see the cached stops: the
 * snapshot is evicted on the spot and the loader answers nothing. ONLY a
 * genuine transport failure (offline, a dropped connection, a 5xx upstream)
 * may fall back to the cache, because nothing authoritative was learned. */
export function createWalkRouteLoader(port: WalkRouteReadPort, snapshots: WalkSnapshotStore): WalkRouteLoader {
  return async (routeId) => resolveLoad(routeId, await attemptLoad(port, routeId), snapshots);
}

function evict(snapshots: WalkSnapshotStore, routeId: string): undefined {
  snapshots.remove(routeId);
  return;
}

function resolveLoad(routeId: string, attempt: LoadAttempt, snapshots: WalkSnapshotStore): WalkRoutePayload | undefined {
  if (attempt.kind === "unavailable") return snapshotPayload(snapshots, routeId);
  if (attempt.kind === "loaded" && attempt.detail !== undefined) {
    const clusters = clustersOfItinerary(attempt.detail.itinerary);
    snapshots.write(routeId, JSON.stringify(clusters));
    return { title: attempt.detail.title, clusters };
  }
  evict(snapshots, routeId);
  return undefined;
}

type LoadAttempt =
  | { readonly kind: "loaded"; readonly detail: WalkRouteDetail | undefined }
  | { readonly kind: "denied" }
  | { readonly kind: "unavailable" };

async function attemptLoad(port: WalkRouteReadPort, routeId: string): Promise<LoadAttempt> {
  try {
    return { kind: "loaded", detail: await loadOwnedRouteDetail(port, routeId) };
  } catch (error) {
    return { kind: isAuthRefusal(error) ? "denied" : "unavailable" };
  }
}

/* Duck-typed on purpose: oRPC errors carry `status`/`code`, the edge's own
 * non-oRPC envelopes answer an HTTP status on a thrown error either way —
 * anything that is not plainly a 401/403-style refusal counts as transport. */
function isAuthRefusal(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const record = error as { readonly status?: unknown; readonly code?: unknown };
  if (record.status === 401 || record.status === 403) return true;
  return record.code === "UNAUTHORIZED" || record.code === "FORBIDDEN";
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
