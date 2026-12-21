/** Public platform adapters and port types for the v4 runtime. */

export * from "./ports";
export {
  BrowserGeoAdapter,
  FakeGeoAdapter,
  createFakeGeoAdapter,
  requestGeoPermission,
  resetGeoPlatform,
  setGeoPlatform,
  type GeoPermission,
} from "./geo";
export { createMemoryGuestStore, type MemoryGuestStore } from "./guest-store/memory";
export { createIndexedDbGuestStore, type IndexedDbGuestStoreOptions } from "./guest-store/indexeddb";
export { createMemoryWorkbenchGateway, type MemoryWorkbenchGateway, type MemoryWorkbenchOptions } from "./workbench/memory";
export { createEdgeHttpWorkbenchGateway, type EdgeHttpWorkbenchOptions } from "./workbench/edge-http";
export { createHeadlessMapSurfaceAdapter, type HeadlessMapSurfaceAdapter } from "./map-surface/headless";
export { createMapLibreSurfaceAdapter, type MapLibreSurfaceOptions } from "./map-surface/maplibre";
export { stripExif, stripExifFromJpeg } from "./share/exif-strip";
export { SHARE_CARD_WIDTH, SHARE_CARD_HEIGHT, createBrowserShareExportAdapter } from "./share/browser";
export { createCaptureShareExportAdapter, type CaptureShareExportAdapter, type SharedCapture } from "./share/capture";
