/**
 * `SavedRouteTimetablePage` — the composition wrapper of `/routes/$routeId`.
 * It owns the two reads (the caller's saved routes, then the timed itinerary
 * over the selected route's points), the timetable projection, the single
 * live route-map surface and the 9:16 EXIF-stripped export; the view
 * underneath stays pure-props.
 */

import { useSuspenseQuery } from "@tanstack/react-query";
import type { SavedRoute } from "@animichi/contract";
import { useCallback, useEffect, useMemo, useState } from "react";
import { listSavedRoutesOptions, planTimetableOptions } from "../../api/hooks/use-bangumi-directory";
import { createIndexedDbGuestStore } from "../../platform/guest-store/indexeddb";
import { useLocale } from "../../i18n/LocaleProvider";
import { SavedRouteTimetableView } from "./SavedRouteTimetableView";
import { RouteMapCanvas } from "./RouteMapCanvas";
import { selectOwnedRoute } from "./lib/auth-projection";
import { projectTimetable } from "./lib/timetable";
import type { SavedRouteTimetableData } from "./lib/types";
import { directoryCopyFor } from "./copy";

export type SavedRouteTimetablePageProps = Readonly<{
  routeId: string;
  /** The one canonical hue derivation, supplied by the route composition. */
  hueFor?: (bangumiId: string) => number;
}>;

function fallbackHue(_bangumiId: string): number {
  return 28;
}

export function SavedRouteTimetablePage({ routeId, hueFor }: SavedRouteTimetablePageProps) {
  const { data: list } = useSuspenseQuery(listSavedRoutesOptions());
  const route = selectOwnedRoute(list.saved_routes, routeId);
  if (route === undefined) throw new Error("unknown route id");
  return <OwnedTimetable key={route.id} route={route} hueFor={hueFor ?? fallbackHue} />;
}

async function exportShareCard(draftId: string, title: string): Promise<void> {
  const { createBrowserShareExportAdapter } = await import("../../platform/share/browser");
  const adapter = createBrowserShareExportAdapter();
  const blob = await adapter.exportCard({ draftId, title, sanitizedPhotoBlob: undefined });
  await adapter.shareCard(blob, title);
}

function useShareExport(route: SavedRoute, data: SavedRouteTimetableData) {
  const [exportState, setExportState] = useState<"idle" | "exporting" | "exported">("idle");
  const onExportShare = useCallback(() => {
    setExportState("exporting");
    void exportShareCard(route.id, data.title).then(() => { setExportState("exported"); }, () => { setExportState("idle"); });
  }, [route.id, data.title]);
  return { exportState, onExportShare };
}

/* Offline field-walk stamps live in the browser guest outbox keyed by route;
 * once the walker stamped a stop, the timetable shows it as visited. */
async function readVisited(routeId: string): Promise<readonly string[]> {
  const entries = await createIndexedDbGuestStore().readCheckInOutbox();
  return entries.filter((entry) => entry.routeId === routeId).map((entry) => entry.pointId);
}

function useVisitedPointIds(routeId: string): readonly string[] {
  const [ids, setIds] = useState<readonly string[]>([]);
  useEffect(() => {
    if (typeof indexedDB === "undefined") return undefined;
    let cancelled = false;
    void readVisited(routeId).then((next) => { if (!cancelled) setIds(next); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [routeId]);
  return ids;
}

function useTimetableState(route: SavedRoute, hueFor: (bangumiId: string) => number) {
  const locale = useLocale();
  const { data: itinerary } = useSuspenseQuery(planTimetableOptions(route.point_ids));
  const visitedPointIds = useVisitedPointIds(route.id);
  const data = useMemo(() => projectTimetable(route, itinerary, visitedPointIds), [route, itinerary, visitedPointIds]);
  const points = useMemo(() => itinerary.ordered_points, [itinerary]);
  const share = useShareExport(route, data);
  return { data, points, copy: directoryCopyFor(locale), locale, hueDegrees: data.bangumiId === undefined ? undefined : hueFor(data.bangumiId), share };
}

function OwnedTimetable({ route, hueFor }: Readonly<{ route: SavedRoute; hueFor: (bangumiId: string) => number }>) {
  const state = useTimetableState(route, hueFor);
  const mapSlot = <RouteMapCanvas points={state.points} label={state.copy.mapStripLabel} locale={state.locale} />;
  const view = { data: state.data, copy: state.copy, walkHref: `/walk/${encodeURIComponent(route.id)}`, dataState: "ready" as const, hueDegrees: state.hueDegrees, mapSlot, ...state.share };
  return <SavedRouteTimetableView {...view} />;
}
