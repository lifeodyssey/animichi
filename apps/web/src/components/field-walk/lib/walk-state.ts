/**
 * The field walk's canonical data shape — connectivity, per-point check-in
 * stamps, the offline outbox count, geo proximity, and the pure derivations
 * every surface reads. Illegal states are unrepresentable: a point is either
 * synced, queued in the outbox, or not stamped at all, and the two facts
 * live in ONE set each, never mirrored across two channels.
 */

import type { ItinerarySessionView, PointClusterView } from "../../../features/itinerary-session/contract";
import { ARRIVAL_PROXIMITY_METERS } from "./constants";
import { distanceMeters } from "./distance";

/** Which stop the walker is looking at, identified by its anchor point id. */
export interface WalkSelection {
  readonly pointId: string;
}

/** Connectivity plus what the outbox still owes the server. */
export interface WalkConnectivity {
  readonly online: boolean;
  readonly pendingOutboxCount: number;
  readonly syncing: boolean;
}

/** One walker's local check-in ledger: synced stamps and queued stamps. */
export interface WalkCheckIns {
  readonly syncedPointIds: ReadonlySet<string>;
  readonly queuedPointIds: ReadonlySet<string>;
}

/** The geo fix the walk bar reports against, or the reason there is none. */
export type WalkGeo = { readonly status: "granted"; readonly latitude: number; readonly longitude: number } | { readonly status: "denied" } | undefined;

/** Everything the surface renders, gathered in one immutable snapshot. */
export interface WalkSurfaceState {
  readonly selection: WalkSelection;
  readonly connectivity: WalkConnectivity;
  readonly checkIns: WalkCheckIns;
  readonly geo: WalkGeo;
  readonly fieldPhotoUrls: Readonly<Record<string, string>>;
  readonly title: string;
  readonly sharing: boolean;
  /** True only while the first hydration read is in flight — absent or
   * false means hydration settled and an empty draft renders the honest
   * empty state, never a perpetual spinner (B6). */
  readonly hydrating?: boolean;
}

/** The stamp state of one anchor point: synced, queued, or unstamped. */
export function pointStamp(pointId: string, checkIns: WalkCheckIns): "synced" | "queued" | "none" {
  if (checkIns.syncedPointIds.has(pointId)) return "synced";
  if (checkIns.queuedPointIds.has(pointId)) return "queued";
  return "none";
}

/** Checked-in stops counted for the walk bar progress (anchors only — one
 * hanko per stop, the number a walker reads as 2 / 6 巡礼済). */
export function walkProgress(view: ItinerarySessionView, checkIns: WalkCheckIns): { readonly checkedIn: number; readonly total: number } {
  const total = view.clusters.length;
  const checkedIn = view.clusters.filter((cluster) => pointStamp(cluster.anchorPoint.id, checkIns) !== "none").length;
  return { checkedIn, total };
}

/** The connectivity pill posture: offline when the device is offline OR the
 * outbox still owes entries — the honest signal before the claim. */
export function connectivityOffline(connectivity: WalkConnectivity): boolean {
  return !connectivity.online || connectivity.pendingOutboxCount > 0;
}

/** The cluster the selection currently names, or the first stop when the
 * selection fell away (a swap replaced the anchor underneath the walker). */
export function selectedCluster(view: ItinerarySessionView, selection: WalkSelection): PointClusterView | undefined {
  const found = view.clusters.find((cluster) => anchorHasPoint(cluster, selection.pointId));
  return found ?? view.clusters[0];
}

function anchorHasPoint(cluster: PointClusterView, pointId: string): boolean {
  if (cluster.anchorPoint.id === pointId) return true;
  return cluster.memberPoints.some((point) => point.id === pointId);
}

/** Meters from the geo fix to one cluster's anchor, or undefined without a fix. */
export function clusterDistanceMeters(geo: WalkGeo, cluster: PointClusterView): number | undefined {
  if (geo?.status !== "granted") return undefined;
  return distanceMeters({ latitude: geo.latitude, longitude: geo.longitude }, cluster.anchorPoint);
}

/** True when the fix sits within the owner-locked arrival radius of the cluster. */
export function withinArrival(distance: number | undefined): boolean {
  return distance !== undefined && distance <= ARRIVAL_PROXIMITY_METERS;
}
