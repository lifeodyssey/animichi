/**
 * The pure projections of the itinerary session: cluster construction from
 * drafts and server groups, the swap/replace algebra, rejection and seed
 * helpers, screenshot validation. Zero reactive state — every function here
 * is total and provable without the session machine.
 */

import { MAX_ITINERARY_POINTS, MAX_SWAP_CANDIDATES } from "@animichi/contract";
import type { CoLocatedStopGroup, DurationSplit, ItineraryDraftPart, Point, SwapStopResponse } from "@animichi/contract";

export type SwapRejectReason = Extract<SwapStopResponse, { outcome: "rejected" }>["reason"];
import type {
  DispatchResult,
  ItineraryCommand,
  ItinerarySessionView,
  PointClusterView,
  SessionTurnIntent,
  StageSeed,
} from "./contract";
import { curateClusters } from "./curation";

const SCREENSHOT_MAX_BYTES = 5 * 1024 * 1024;
const SCREENSHOT_IMAGE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/webp"];

export function isValidationErrorCode(reason: string): reason is "unsupported_file" | "file_too_large" | "files_required" {
  return reason === "unsupported_file" || reason === "file_too_large" || reason === "files_required";
}

export function screenshotRefusal(files: readonly Blob[]): string | undefined {
  if (files.length === 0) return "files_required";
  const invalid = files.find((file) => !SCREENSHOT_IMAGE_TYPES.includes(file.type) || file.size === 0 || file.size > SCREENSHOT_MAX_BYTES);
  if (invalid === undefined) return undefined;
  return invalid.size > SCREENSHOT_MAX_BYTES ? "file_too_large" : "unsupported_file";
}

export function rejected(command: ItineraryCommand | SessionTurnIntent, reason: string): DispatchResult {
  return { type: "rejected", command, reason };
}

export function forwardAbort(parent: AbortSignal, child: AbortController): () => void {
  const forward = (): void => { child.abort(); };
  parent.addEventListener("abort", forward, { once: true });
  return () => { parent.removeEventListener("abort", forward); };
}

export function initialSeed(seed: StageSeed | undefined): StageSeed | undefined {
  if (seed === undefined) return undefined;
  const clusters = curateClusters(seed.clusters);
  const totalPointCount = Math.min(seed.totalPointCount, MAX_ITINERARY_POINTS);
  return { sessionId: seed.sessionId, draftId: seed.draftId, clusters, totalPointCount };
}

export function initialView(sessionId: string, seed: StageSeed | undefined): ItinerarySessionView {
  const stage: ItinerarySessionView["stage"] = seed === undefined ? "idle" : "curating";
  const base = { sessionId, stage, seed, clusters: seed?.clusters ?? [], microBlocks: [], recognizedCandidates: [], error: undefined, undoAvailableUntil: undefined, turnActive: false };
  return { ...base, revision: 0 };
}

export function clustersFromDraft(draft: ItineraryDraftPart): PointClusterView[] {
  return draft.stops.map((stop) => clusterFromStop(stop.group, stop.duration));
}

export function clusterFromStop(group: CoLocatedStopGroup, duration: DurationSplit): PointClusterView {
  const anchorPoint = group.points.reduce((found, point) => (point.id === group.anchorPointId ? point : found));
  const memberPoints = group.points.filter((point) => point.id !== anchorPoint.id);
  const swapCandidates = group.swapCandidates.filter((candidate) => candidate.id !== anchorPoint.id).slice(0, MAX_SWAP_CANDIDATES);
  return { groupId: group.groupId, anchorPoint, memberPoints, swapCandidates, duration };
}

export function swapCluster(cluster: PointClusterView, replacement: Point): PointClusterView {
  const oldAnchor = cluster.anchorPoint;
  const memberPoints = [oldAnchor, ...cluster.memberPoints.filter((point) => point.id !== replacement.id)];
  const remaining = cluster.swapCandidates.filter((point) => point.id !== replacement.id);
  const swapCandidates = [oldAnchor, ...remaining].slice(0, MAX_SWAP_CANDIDATES);
  return { ...cluster, anchorPoint: replacement, memberPoints, swapCandidates };
}

export function replaceCluster(clusters: readonly PointClusterView[], index: number, next: PointClusterView): PointClusterView[] {
  return clusters.map((cluster, current) => (current === index ? next : cluster));
}

export function clusterFromServerGroup(group: CoLocatedStopGroup, duration: DurationSplit): PointClusterView {
  const anchorPoint = group.points.reduce((found, point) => (point.id === group.anchorPointId ? point : found));
  return {
    groupId: group.groupId, anchorPoint, duration,
    memberPoints: group.points.filter((point) => point.id !== anchorPoint.id),
    swapCandidates: group.swapCandidates,
  };
}

export function sameCluster(left: PointClusterView, right: PointClusterView): boolean {
  return left.groupId === right.groupId
    && left.anchorPoint.id === right.anchorPoint.id
    && samePointIds(left.memberPoints, right.memberPoints)
    && samePointIds(left.swapCandidates, right.swapCandidates)
    && left.duration.transitMinutes === right.duration.transitMinutes
    && left.duration.walkMinutes === right.duration.walkMinutes
    && left.duration.dwellMinutes === right.duration.dwellMinutes;
}

export function samePointIds(left: readonly Point[], right: readonly Point[]): boolean {
  return left.length === right.length && left.every((point, index) => point.id === right[index]?.id);
}

export function swapErrorCode(reason: SwapRejectReason): NonNullable<ItinerarySessionView["error"]> {
  return reason === "session_expired" ? "session_expired" : "invalid_input";
}

export function pointIdsOf(clusters: readonly PointClusterView[]): string[] {
  const ids = clusters.flatMap((cluster) => [cluster.anchorPoint.id, ...cluster.memberPoints.map((point) => point.id)]);
  return [...new Set(ids)].slice(0, MAX_ITINERARY_POINTS);
}
