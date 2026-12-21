/**
 * `SavedRouteTimetablePage` — the composition wrapper of `/routes/$routeId`.
 * It owns the two reads (the caller's saved routes, then the timed itinerary
 * over the selected route's points), the timetable projection, and the walk
 * navigation callback; the view underneath stays pure-props.
 */

import { useSuspenseQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { listSavedRoutesOptions, planTimetableOptions } from "../../api/hooks/use-bangumi-directory";
import type { Locale } from "../../i18n/locales";
import { SavedRouteTimetableView } from "./SavedRouteTimetableView";
import { selectOwnedRoute } from "./lib/auth-projection";
import { projectTimetable } from "./lib/timetable";
import { directoryCopyFor } from "./copy";

export type SavedRouteTimetablePageProps = Readonly<{
  routeId: string;
  locale: Locale;
  /** Walk-mode handoff; wired by the route once `/walk/$savedRouteId` exists. */
  onOpenWalk?: (routeId: string) => void;
}>;

export function SavedRouteTimetablePage({ routeId, locale, onOpenWalk }: SavedRouteTimetablePageProps) {
  const { data: list } = useSuspenseQuery(listSavedRoutesOptions());
  const route = selectOwnedRoute(list.saved_routes, routeId);
  if (route === undefined) throw new Error("unknown route id");
  return <OwnedTimetable key={route.id} route={route} locale={locale} onOpenWalk={onOpenWalk} />;
}

function walkCallback(onOpenWalk: ((routeId: string) => void) | undefined, routeId: string): (() => void) | undefined {
  return onOpenWalk === undefined ? undefined : () => { onOpenWalk(routeId); };
}

function OwnedTimetable({ route, locale, onOpenWalk }: Readonly<{ route: { id: string; title: string; status: string; point_ids: readonly string[] }; locale: Locale; onOpenWalk?: ((routeId: string) => void) | undefined }>) {
  const { data: itinerary } = useSuspenseQuery(planTimetableOptions(route.point_ids));
  const data = useMemo(() => projectTimetable(route, itinerary), [route, itinerary]);
  const view = { data, copy: directoryCopyFor(locale), onOpenWalk: walkCallback(onOpenWalk, route.id), dataState: "ready" as const };
  return <SavedRouteTimetableView {...view} />;
}
