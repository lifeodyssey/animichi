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
}>;

export function SavedRouteTimetablePage({ routeId, locale }: SavedRouteTimetablePageProps) {
  const { data: list } = useSuspenseQuery(listSavedRoutesOptions());
  const route = selectOwnedRoute(list.saved_routes, routeId);
  if (route === undefined) throw new Error("unknown route id");
  return <OwnedTimetable key={route.id} route={route} locale={locale} />;
}

function OwnedTimetable({ route, locale }: Readonly<{ route: { id: string; title: string; status: string; point_ids: readonly string[] }; locale: Locale }>) {
  const { data: itinerary } = useSuspenseQuery(planTimetableOptions(route.point_ids));
  const data = useMemo(() => projectTimetable(route, itinerary), [route, itinerary]);
  /* The walk CTA stays in the view for the walk surface FE-T3B lands: today
   * `/walk/$savedRouteId` does not exist on main, so production renders no
   * link to a 404. When that route exists, this composition passes
   * `walkHref` and the CTA lights up — the view needs no change. */
  const view = { data, copy: directoryCopyFor(locale), dataState: "ready" as const };
  return <SavedRouteTimetableView {...view} />;
}
