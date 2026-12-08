import type { LatLng } from "@animichi/contract";
import type { FitBoundsOptions, LngLatBoundsLike } from "maplibre-gl";

/** Where a basemap looks: what it must show, and how it fits that in. */
export interface BasemapView {
  readonly bounds: LngLatBoundsLike;
  readonly fit: FitBoundsOptions;
}

const OVERVIEW_PADDING_PX = 64;
const OVERVIEW_CLOSEST_ZOOM = 12;

/** In Japan, about a metre to the pixel: stops fifty metres apart have their pins
 * apart, and the streets around them are still in view. */
const CLOSE_UP_CLOSEST_ZOOM = 16;
/** A place on its own is shown with its neighbourhood around it. */
const ONE_PLACE_ZOOM = 15;
/** Room for a pin at the edge and, below, for the credits button in the corner. */
const CLOSE_UP_PADDING_PX = { top: 32, right: 32, bottom: 48, left: 32 };

function boundsOf(points: readonly LatLng[]): [[number, number], [number, number]] {
  const lngs = points.map((point) => point.lng);
  const lats = points.map((point) => point.lat);
  return [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]];
}

/** The area the points are in. */
export function overview(points: readonly LatLng[]): BasemapView {
  return { bounds: boundsOf(points), fit: { padding: OVERVIEW_PADDING_PX, maxZoom: OVERVIEW_CLOSEST_ZOOM, animate: false } };
}

/** The points themselves, filling the picture. */
export function closeUp(points: readonly LatLng[]): BasemapView {
  const [[west, south], [east, north]] = boundsOf(points);
  const isOnePlace = west === east && south === north;
  const maxZoom = isOnePlace ? ONE_PLACE_ZOOM : CLOSE_UP_CLOSEST_ZOOM;
  return { bounds: [[west, south], [east, north]], fit: { padding: CLOSE_UP_PADDING_PX, maxZoom, animate: false } };
}
