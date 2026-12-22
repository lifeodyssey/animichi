/**
 * Micro-blocks feature barrel — the closed 5-block `@json-render` catalog
 * (ADR-0013 Tier 2) and its fail-closed boundary renderer.
 */

export { microBlockCatalog, createMicroBlockRegistry } from "./catalog";
export type { MicroBlockCatalog, MicroBlockRegistry } from "./catalog";
export { MicroBlockRenderer } from "./MicroBlockRenderer";
export type { MicroBlockRendererProps } from "./MicroBlockRenderer";
export { WeatherRouteCompareBlock } from "./WeatherRouteCompareBlock";
export { TransitWalkStripBlock } from "./TransitWalkStripBlock";
export { ClarifyChoiceChipsBlock } from "./ClarifyChoiceChipsBlock";
export { PointHoursNoticeBlock } from "./PointHoursNoticeBlock";
export { SearchResultPointsBlock } from "./SearchResultPointsBlock";
export { DEFAULT_MICRO_BLOCK_LABELS, microBlockLabels } from "./lib/labels";
export type { MicroBlockLabels } from "./lib/labels";
export { microBlockSpecOf, validateMicroBlockSpec } from "./lib/micro-block-spec";
export type { MicroBlockRuntime, MicroBlockSpec } from "./lib/micro-block-spec";
export { pointHoursTone } from "./lib/point-hours";
