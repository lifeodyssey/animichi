import type { AnimeOverviewCircle, LatLng } from "@animichi/contract";
import type { Map as MapLibreMap } from "maplibre-gl";
import { attachMapLibre, mountMapLibre, type MapLibreHandle, type MapLibreMountOptions } from "../maplibre/maplibre-adapter";
import { closeUp, overview, type BasemapView } from "./basemap-camera";
import type { PointPlacement } from "./bubble-geometry";

export type BasemapStatus = "loading" | "ready" | "fallback";

/** A map read closely: it stays on its subjects however its window changes, and
 * its credits can be read by everyone. */
export type CloseReading = Readonly<{
  /** How many of the map's points, from the first, are what it is about. */
  subjects: number;
  /** What the credits button is called, in the page's language. */
  creditsLabel: string;
}>;

/** Generic basemap mount: frame the tiles around a set of coordinates. */
export type MountBasemapOptions = Readonly<{
  container: HTMLElement;
  points: readonly LatLng[];
  onStatus: (status: BasemapStatus) => void;
  onProject?: (placements: readonly PointPlacement[]) => void;
  /** Static-first surfaces (issue #261 C3a) mount the map non-interactive. */
  interactive?: boolean;
  /** Omitted, the map is an overview: all its points, fitted once as it loads. */
  closeReading?: CloseReading;
}>;

export type MountBubbleMapOptions = Readonly<{
  container: HTMLElement;
  circles: readonly AnimeOverviewCircle[];
  onStatus: (status: BasemapStatus) => void;
}>;

export type BubbleMapHandle = MapLibreHandle;

const viewOf = ({ points, closeReading }: MountBasemapOptions): BasemapView => {
  return closeReading ? closeUp(points.slice(0, closeReading.subjects)) : overview(points);
};

const look = (map: MapLibreMap, options: MountBasemapOptions): void => {
  if (options.points.length === 0) return;
  const { bounds, fit } = viewOf(options);
  map.fitBounds(bounds, fit);
};

const projectPoints = (map: MapLibreMap, options: MountBasemapOptions): void => {
  const { clientWidth, clientHeight } = options.container;
  if (!clientWidth || !clientHeight) return;
  options.onProject?.(options.points.map(({ lat, lng }) => {
    const { x, y } = map.project([lng, lat]);
    return { leftPct: x / clientWidth * 100, topPct: y / clientHeight * 100 };
  }));
};

/** Look and place the pins again whenever the map changes shape. */
const keepLooking = (options: MountBasemapOptions, map: MapLibreMap): (() => void) => {
  const project = () => { projectPoints(map, options); };
  const observer = new ResizeObserver(() => { map.resize(); look(map, options); project(); });
  map.on("move", project);
  observer.observe(options.container);
  return () => { observer.disconnect(); map.off("move", project); };
};

/** Over a still map the pins' layer speaks for the picture, so the canvas is left out. */
const startCloseReading = (options: MountBasemapOptions, map: MapLibreMap): (() => void) => {
  if (options.interactive === false) map.getCanvas().setAttribute("aria-hidden", "true");
  return keepLooking(options, map);
};

const onBasemapLoad = (options: MountBasemapOptions, map: MapLibreMap): (() => void) | undefined => {
  look(map, options);
  projectPoints(map, options);
  options.onStatus("ready");
  return options.closeReading ? startCloseReading(options, map) : undefined;
};

/** A close reading opens where it will look, and names its credits. */
const closeReadingOptions = (options: MountBasemapOptions): Partial<MapLibreMountOptions> => {
  if (!options.closeReading) return {};
  const { bounds, fit } = viewOf(options);
  return { bounds, fitBoundsOptions: fit, locale: { "AttributionControl.ToggleAttribution": options.closeReading.creditsLabel } };
};

const loadBasemapStyle = async () => {
  const { createMapStyle } = await import("../map-spike/map-style");
  return createMapStyle("pmtiles");
};

const mountOptions = (options: MountBasemapOptions): MapLibreMountOptions => ({
  ...closeReadingOptions(options),
  attributionControl: { compact: true },
  container: options.container,
  interactive: options.interactive ?? true,
  onError: () => { options.onStatus("fallback"); },
  onLoad: ({ map }: { map: MapLibreMap }) => onBasemapLoad(options, map),
  registerPmtiles: true,
  style: loadBasemapStyle,
});

export const mountBasemap = async (options: MountBasemapOptions): Promise<BubbleMapHandle> => {
  return mountMapLibre(mountOptions(options));
};

export const attachBasemap = (options: MountBasemapOptions): (() => void) => {
  return attachMapLibre(mountOptions(options));
};

const circlePoints = (circles: readonly AnimeOverviewCircle[]): readonly LatLng[] => {
  return circles.map(({ lat, lng }) => ({ lat, lng }));
};

/** Bubble-map entry kept for BubbleMap.tsx: circles only frame the bounds. */
export const attachBubbleMap = (options: MountBubbleMapOptions): (() => void) => {
  return attachBasemap({
    container: options.container,
    points: circlePoints(options.circles),
    onStatus: options.onStatus,
  });
};
