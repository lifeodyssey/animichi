/**
 * The field-walk seed and outbox ledger derivations — the pure data-shape
 * half of the walk controller: boundary-parsing the persisted draft clusters,
 * hydration and outbox-snapshot patches over the canonical snapshot shape,
 * and the check-in entry identity helpers. Zero async, zero IO: everything
 * here is a pure function of its inputs (the counter fallback excepted,
 * which only mints collision-free ids when the host injects none).
 */

import type { ItinerarySessionView, PointClusterView } from "../../../features/itinerary-session/contract";
import type { OfflineCheckInEntry } from "../../../platform/ports";
import type { WalkRouteDeps } from "./walk-deps";
import type { WalkSelection } from "./walk-state";
import type { WalkControllerSnapshot } from "./walk-controller";

/** Boundary validation of the draft's persisted cluster snapshot: untrusted
 * storage input parsed ONCE here; entries failing the shape are dropped. */
export function parseSeedClusters(clustersJson: string): readonly PointClusterView[] {
  try {
    const parsed: unknown = JSON.parse(clustersJson);
    const entries = Array.isArray(parsed) ? parsed : [];
    return entries.filter(isClusterLike);
  } catch {
    return [];
  }
}

function isClusterLike(value: unknown): value is PointClusterView {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.groupId === "string" && typeof candidate.anchorPoint === "object" && candidate.anchorPoint !== null && Array.isArray(candidate.memberPoints);
}

export function hydrationPatch(
  state: WalkControllerSnapshot, clusters: readonly PointClusterView[], draftId: string | undefined, outbox: readonly OfflineCheckInEntry[],
): Partial<WalkControllerSnapshot> {
  const selection = state.selection ?? firstSelectionOf(clusters);
  /* A reload finds the outbox the previous session persisted: those entries
   * ARE queued stamps — restored, never dropped — so the walker sees exactly
   * the hanko they stamped before the mountain swallowed the signal. */
  const restored = new Set(outbox.map((entry) => entry.pointId));
  const seeded = { ...state, queuedPointIds: new Set([...state.queuedPointIds, ...restored]) };
  return { clusters, draftId, selection, ...outboxPatch(seeded, outbox) };
}

function firstSelectionOf(clusters: readonly PointClusterView[]): WalkSelection | undefined {
  const first = clusters[0];
  return first === undefined ? undefined : { pointId: first.anchorPoint.id };
}

export function outboxPatch(state: WalkControllerSnapshot, remaining: readonly OfflineCheckInEntry[]): Partial<WalkControllerSnapshot> {
  const stillQueued = new Set(remaining.map((entry) => entry.pointId));
  const drained = [...state.queuedPointIds].filter((pointId) => !stillQueued.has(pointId));
  return {
    pendingOutboxCount: remaining.length,
    queuedPointIds: new Set([...state.queuedPointIds].filter((pointId) => stillQueued.has(pointId))),
    syncedPointIds: new Set([...state.syncedPointIds, ...drained]),
  };
}

export function withoutPoint(pointIds: ReadonlySet<string>, pointId: string): ReadonlySet<string> {
  return new Set([...pointIds].filter((id) => id !== pointId));
}

export function deviceIdOf(routeId: string): string {
  return `walk-device:${routeId}`;
}

/* The outbox is browser-wide while the walk's stamps display is per-walk:
 * only entries minted under THIS walk's route id count as its pending or
 * synced hanko. Unscoped entries (minted before scoping existed) belong to
 * no walk's display — they replay under the caller's key as before. */
export function entriesOfRoute(entries: readonly OfflineCheckInEntry[], routeId: string): readonly OfflineCheckInEntry[] {
  return entries.filter((entry) => entry.routeId === routeId);
}

/* Queued stamps only surface alongside the stops they were stamped on: a
 * walk whose clusters never resolve (ownership refused, no matching draft)
 * is an empty walk, and an empty walk shows no predecessor's pending hanko
 * — mirroring the controller's replay gate. */
export function outboxWithClusters(clustersJson: string | undefined, outbox: readonly OfflineCheckInEntry[]): readonly OfflineCheckInEntry[] {
  if (clustersJson === undefined) return [];
  return parseSeedClusters(clustersJson).length === 0 ? [] : outbox;
}

/* Strict ownership for replay: only entries minted under THIS walk replay
 * under its device key — another walk's stamps stay queued for its own
 * replay, and unscoped legacy entries upload nowhere rather than under a
 * wrong key. Curried so the controller binds its route once per sync. */
export function entryOwnedByRoute(routeId: string): (entry: OfflineCheckInEntry) => boolean {
  return (entry) => entry.routeId === routeId;
}

/** Resolve the display name of any point inside the walk's clusters. */
export function pointNameOf(clusters: readonly PointClusterView[], pointId: string): string {
  for (const cluster of clusters) {
    if (cluster.anchorPoint.id === pointId) return cluster.anchorPoint.name;
    const member = cluster.memberPoints.find((point) => point.id === pointId);
    if (member !== undefined) return member.name;
  }
  return "";
}

/** Mint one walk check-in entry, tagged with the walk it was stamped in. */
export function mintWalkEntry(deps: WalkRouteDeps, routeId: string, pointId: string): OfflineCheckInEntry {
  const now = deps.now ?? (() => Date.now());
  return { entryId: mintEntryId(deps), pointId, checkedInAt: new Date(now()).toISOString(), photoKey: undefined, note: undefined, routeId };
}

let fallbackEntryCounter = 0;

export function mintEntryId(deps: WalkRouteDeps): string {
  if (deps.mintEntryId !== undefined) return deps.mintEntryId();
  fallbackEntryCounter += 1;
  return `walk-entry-${String(fallbackEntryCounter)}-${String(Math.random())}`;
}

/** The session-shaped view the surface renders, derived from the snapshot. */
export function sessionViewOf(snapshot: WalkControllerSnapshot, routeId: string): ItinerarySessionView {
  const stage = snapshot.clusters.length === 0 ? "curating" : "settled";
  const error = snapshot.hydrationFailed ? "upstream_unavailable" as const : undefined;
  return { sessionId: routeId, stage, seed: undefined, clusters: snapshot.clusters, microBlocks: [], error, undoAvailableUntil: undefined, revision: snapshot.revision };
}
