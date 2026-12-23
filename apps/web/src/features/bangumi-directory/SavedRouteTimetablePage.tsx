/**
 * `SavedRouteTimetablePage` — the composition wrapper of `/routes/$routeId`.
 * It owns the two reads (the caller's saved routes, then the timed itinerary
 * over the selected route's points), the timetable projection, the single
 * live route-map surface and the 9:16 EXIF-stripped export; the view
 * underneath stays pure-props.
 */

import { useSuspenseQuery } from "@tanstack/react-query";
import type { SavedRoute } from "@animichi/contract";
import { useCallback, useMemo, useState } from "react";
import { listSavedRoutesOptions, planTimetableOptions } from "../../api/hooks/use-bangumi-directory";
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

function useTimetableState(route: SavedRoute, hueFor: (bangumiId: string) => number) {
  const locale = useLocale();
  const { data: itinerary } = useSuspenseQuery(planTimetableOptions(route.point_ids));
  const data = useMemo(() => projectTimetable(route, itinerary), [route, itinerary]);
  const points = useMemo(() => itinerary.ordered_points, [itinerary]);
  const share = useShareExport(route, data);
  return { data, points, copy: directoryCopyFor(locale), hueDegrees: data.bangumiId === undefined ? undefined : hueFor(data.bangumiId), share };
}

function OwnedTimetable({ route, hueFor }: Readonly<{ route: SavedRoute; hueFor: (bangumiId: string) => number }>) {
  const state = useTimetableState(route, hueFor);
  const mapSlot = <RouteMapCanvas points={state.points} label={state.copy.mapStripLabel} />;
  const view = { data: state.data, copy: state.copy, walkHref: `/walk/${encodeURIComponent(route.id)}`, dataState: "ready" as const, hueDegrees: state.hueDegrees, mapSlot, ...state.share };
  return <SavedRouteTimetableView {...view} />;
}
