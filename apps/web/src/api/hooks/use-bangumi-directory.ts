/**
 * Query hooks behind the Bangumi directory routes. Transport discipline per
 * `apps/web/AGENTS.md`: component → hook → client — the visual layer never
 * touches oRPC. The reads are the two public catalog surfaces (`popular` at
 * the wire cap for the catalog index, `animeOverview` for the detail) plus
 * the signed-in SavedRoute reads the timetable composes.
 */

import { useSuspenseQuery } from "@tanstack/react-query";
import type { AnimeOverview, PopularBangumi } from "@animichi/contract";
import { catalog, routePlanning, users } from "../orpc";
import { animeOverviewOptions } from "./use-anime-overview";

/** The catalog index reads the full public ranking up to the wire cap. */
export const POPULAR_LIMIT_MAX = 50;

export function popularCatalogOptions() {
  return catalog().popular.queryOptions({ input: { limit: POPULAR_LIMIT_MAX }, queryKey: ["catalog", "popular", POPULAR_LIMIT_MAX] });
}

export function usePopularCatalog(): readonly PopularBangumi[] {
  const { data } = useSuspenseQuery(popularCatalogOptions());
  return data.bangumi;
}

/** Query options for the detail directory read — the shared anime-overview
 * options, so the loader prefetch and the suspense hook hydrate one cache entry
 * and the directory and any sibling consumer never double-fetch. */
export function bangumiDirectoryOptions(bangumiId: string) {
  return animeOverviewOptions(bangumiId);
}

export function useBangumiDirectory(bangumiId: string): AnimeOverview {
  const { data } = useSuspenseQuery(bangumiDirectoryOptions(bangumiId));
  return data;
}

export function listSavedRoutesOptions() {
  return users().listSavedRoutes.queryOptions();
}

/** Query options for planning the timetable over one SavedRoute's points
 * through the signed-in itinerary door. */
export function planTimetableOptions(pointIds: readonly string[]) {
  return routePlanning().planItinerary.queryOptions({ input: { point_ids: [...pointIds] } });
}
