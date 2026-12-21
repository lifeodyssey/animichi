/**
 * The pilgrimage-stage public barrel — the pure-props Tier-1 surfaces, their
 * label types, and the pure helpers hosts may reuse. Everything behind this
 * seam is host-agnostic: no network, no storage, no MapLibre, no MCP.
 */

export { PointMapCanvas } from "./PointMapCanvas";
export type { PointMapCanvasLabels, PointMapCanvasProps } from "./PointMapCanvas";
export { ItineraryDraftList, curatedStopsOf, draftListIsBusy, undoIsActive } from "./ItineraryDraftList";
export type { ItineraryDraftListLabels, ItineraryDraftListProps } from "./ItineraryDraftList";
export { PointPostcardCompare, animeFrameUrlOf, compareIsEmpty } from "./PointPostcardCompare";
export type { PointPostcardCompareLabels, PointPostcardCompareProps } from "./PointPostcardCompare";
export { bangumiHueOf, bangumiLabelOf, boundsOfPoints, collectClusterPoints, distinctClusterPoints, focusTargetFor, schematicPositionsOf } from "./lib/clusters";
export { clampSliderPercent, percentFromPointer, sliderKeyTarget, sliderValueNow } from "./lib/slider";
export { durationHasTravel } from "./lib/duration";
export { CURATED_STOP_LIMIT, MAX_SWAP_CANDIDATES, UNDO_WINDOW_MS } from "./lib/constants";
