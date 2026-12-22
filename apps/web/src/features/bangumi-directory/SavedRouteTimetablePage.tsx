/**
 * `SavedRouteTimetablePage` — the composition wrapper of `/routes/$routeId`.
 * It owns the two reads (the caller's saved routes, then the timed itinerary
 * over the selected route's points), the timetable projection, and the walk
 * navigation callback; the view underneath stays pure-props.
 */

import { useSuspenseQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { listSavedRoutesOptions, planTimetableOptions } from "../../api/hooks/use-bangumi-directory";
import { useLocale } from "../../i18n/LocaleProvider";
import { SavedRouteTimetableView } from "./SavedRouteTimetableView";
import { selectOwnedRoute } from "./lib/auth-projection";
import { projectTimetable } from "./lib/timetable";
import { directoryCopyFor } from "./copy";

export type SavedRouteTimetablePageProps = Readonly<{
  routeId: string;
}>;

export function SavedRouteTimetablePage({ routeId }: SavedRouteTimetablePageProps) {
  const { data: list } = useSuspenseQuery(listSavedRoutesOptions());
  const route = selectOwnedRoute(list.saved_routes, routeId);
  if (route === undefined) throw new Error("unknown route id");
  return <OwnedTimetable key={route.id} route={route} />;
}

function OwnedTimetable({ route }: Readonly<{ route: { id: string; title: string; status: string; point_ids: readonly string[] } }>) {
  const locale = useLocale();
  const { data: itinerary } = useSuspenseQuery(planTimetableOptions(route.point_ids));
  const data = useMemo(() => projectTimetable(route, itinerary), [route, itinerary]);
  /* `/walk/$id` is live on main (FE-T3B): the walk CTA is a real href into
   * Field Walk mode for this very SavedRoute, so the handoff is an ordinary
   * navigation the browser can open, copy and restore. */
  const walkHref = `/walk/${encodeURIComponent(route.id)}`;
  const view = { data, copy: directoryCopyFor(locale), walkHref, dataState: "ready" as const };
  return <SavedRouteTimetableView {...view} />;
}
