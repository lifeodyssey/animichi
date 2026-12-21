/**
 * Bangumi directory feature barrel — the one import surface of the
 * `features/bangumi-directory/` deep module (FE-T3D). Consumers import from
 * this barrel; never reach into individual files so the module can reorganize
 * underneath. Everything exported is pure props or pure logic: reads live in
 * the composing hooks (`src/api/hooks`) and the route wrappers.
 */

export { BangumiCatalogView } from "./BangumiCatalogView";
export type { BangumiCatalogViewProps } from "./BangumiCatalogView";
export { BangumiDetailView } from "./BangumiDetailView";
export type { BangumiDetailViewProps } from "./BangumiDetailView";
export { SavedRouteTimetableView, LegStrip } from "./SavedRouteTimetableView";
export type { SavedRouteTimetableViewProps } from "./SavedRouteTimetableView";
export { HueAccent, hueStyle } from "./HueAccent";
export { directoryCopyFor, minutesText } from "./copy";
export { filterCatalogEntries, entryMatchesQuery, normalizeQuery } from "./lib/filter";
export { togglePointSelection, selectionIsFull, pruneSelection } from "./lib/selection";
export { virtualWindowFor, windowRowCount } from "./lib/virtual-rows";
export type { VirtualWindow } from "./lib/virtual-rows";
export { foldLegSegments, legsByArrivalStop, projectTimetable, routeBangumiTitles } from "./lib/timetable";
export { handoffSearchOf, handoffPointIds } from "./lib/handoff";
export type { ChatHandoffSearch } from "./lib/handoff";
export { projectCatalogEntries, projectCatalogEntry, projectDirectoryRow, projectDirectoryRows } from "./lib/projection";
export type { HueDerivation } from "./lib/projection";
export { bangumiAlternates, bangumiHead, bangumiTitle, buildBangumiJsonLd, buildBreadcrumb, buildSceneImages, catalogHead, catalogTitle } from "./lib/seo";
export type { BangumiHead, BangumiHeadMeta, HreflangLink } from "./lib/seo";
export { useVirtualRows } from "./use-virtual-rows";
export type { VirtualRowsBinding } from "./use-virtual-rows";
export {
  MAX_HANDOFF_POINTS,
  MAX_ITINERARY_POINTS,
  POINT_LIST_VIRTUALIZATION_THRESHOLD,
  VIRTUAL_OVERSCAN_ROWS,
  VIRTUAL_ROW_HEIGHT_PX,
} from "./lib/constants";
export type {
  BangumiCatalogEntry,
  DirectoryCopy,
  DirectoryLocale,
  DirectoryPointRow,
  PointSelection,
  SavedRouteTimetableData,
  TimetableLeg,
  TimetableStop,
} from "./lib/types";
