/**
 * Pure stage helpers for the Progressive Option 1 `/chat` workbench:
 * Act 1 (quiet centered launchpad) vs Act 2 (auto-collapsed rail + borderless
 * stream + 60% live map & floating postcard), work title extraction, travel
 * summary formatting, and desktop viewport detection so only ONE live
 * `PointMapCanvas` instance ever mounts at once.
 */

import { useEffect, useState } from "react";
import type { Point } from "@animichi/contract";
import type { ItinerarySessionView, PointClusterView } from "../../features/itinerary-session/contract";
import type { WorkbenchMessage } from "./ChatTranscript";

const COMPACT_STAGE_MEDIA = "(max-width: 1023px)";

/** True once the conversation has left the quiet Act 1 launchpad: any turn,
 * curated stop, micro-block, recognized candidate, active turn, or error. */
export function hasActiveCanvasOf(view: ItinerarySessionView, messages: readonly WorkbenchMessage[]): boolean {
  if (messages.length > 0 || view.clusters.length > 0 || view.microBlocks.length > 0) return true;
  if ((view.recognizedCandidates ?? []).length > 0 || view.recognitionClarification !== undefined) return true;
  return view.turnActive === true || view.error !== undefined;
}

/** Single route-level work/area header derived once from the clusters so the
 * work name is never repeated on every stop row. */
export function primaryWorkTitleOf(clusters: readonly PointClusterView[], fallback: string): string {
  const first = clusters[0]?.anchorPoint;
  if (first === undefined) return fallback;
  if (first.title !== undefined && first.title.trim() !== "") return first.title;
  return first.city !== undefined && first.city.trim() !== "" ? first.city : fallback;
}

/** Total transit & walk minutes across the curated draft stops. */
export function totalTravelOf(clusters: readonly PointClusterView[]): Readonly<{ transitMinutes: number; walkMinutes: number }> {
  return clusters.reduce(
    (acc, cluster) => ({ transitMinutes: acc.transitMinutes + cluster.duration.transitMinutes, walkMinutes: acc.walkMinutes + cluster.duration.walkMinutes }),
    { transitMinutes: 0, walkMinutes: 0 },
  );
}

/** The active stop for the floating gallery postcard: explicit selection if
 * plotted, else the first curated stop anchor. */
export function activePostcardPointOf(clusters: readonly PointClusterView[], selectedPointId: string | undefined): Point | undefined {
  if (clusters.length === 0) return undefined;
  if (selectedPointId === undefined) return clusters[0]?.anchorPoint;
  for (const cluster of clusters) {
    if (cluster.anchorPoint.id === selectedPointId) return cluster.anchorPoint;
    const member = cluster.memberPoints.find((point) => point.id === selectedPointId);
    if (member !== undefined) return member;
  }
  return clusters[0]?.anchorPoint;
}

/** Distinct scene count across the curated clusters. */
export function sceneCountOf(clusters: readonly PointClusterView[]): number {
  const ids = new Set<string>();
  for (const cluster of clusters) {
    ids.add(cluster.anchorPoint.id);
    for (const member of cluster.memberPoints) ids.add(member.id);
  }
  return ids.size;
}

function readDesktopMatch(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return true;
  return !window.matchMedia(COMPACT_STAGE_MEDIA).matches;
}

function subscribeDesktopMedia(setDesktop: (matches: boolean) => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => undefined;
  const query = window.matchMedia(COMPACT_STAGE_MEDIA);
  const update = () => { setDesktop(!query.matches); };
  update();
  query.addEventListener("change", update);
  return () => { query.removeEventListener("change", update); };
}

/** Viewport fold listener gating the single live `MapSurfacePort`: true at
 * `>= 1024px` (desktop right 60% stage), false below (mobile/tablet sheet). */
export function useIsDesktopStage(): boolean {
  const [desktop, setDesktop] = useState(readDesktopMatch);
  useEffect(() => subscribeDesktopMedia(setDesktop), []);
  return desktop;
}
