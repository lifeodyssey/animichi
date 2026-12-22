/**
 * Browser MapSurfacePort adapter over maplibre-gl, dynamically imported
 * client-only. The engine owns the 60fps camera animation; this port only
 * receives discrete focus/fit commands. Every overlay layer inserts before
 * `firstSymbolId` so labels stay above data (`addLayer(itineraryLine, …)`).
 */

import "maplibre-gl/dist/maplibre-gl.css";
import type { GeoJSONSource, Map as MapLibreMap, Source, StyleSpecification } from "maplibre-gl";
import type { Point } from "@animichi/contract";
import type {
  MapBoundsTarget,
  MapFocusTarget,
  MapSurfacePort,
  MapSurfaceStatus,
} from "../ports";

const ITINERARY_SOURCE_ID = "itinerary";
const ITINERARY_LINE_LAYER_ID = "itineraryLine";

export interface MapLibreSurfaceOptions {
  readonly style: StyleSpecification;
}

interface PendingPoints {
  readonly points: readonly Point[];
  readonly firstSymbolId: string | undefined;
}

/** Create the MapLibre-backed map surface (mounts client-side only). */
export function createMapLibreSurfaceAdapter(options: MapLibreSurfaceOptions): MapSurfacePort {
  return new MapLibreSurfaceAdapter(options);
}

class MapLibreSurfaceAdapter implements MapSurfacePort {
  private readonly options: MapLibreSurfaceOptions;
  private map: MapLibreMap | undefined;
  private currentStatus: MapSurfaceStatus = "loading";
  private pending: PendingPoints | undefined;

  constructor(options: MapLibreSurfaceOptions) {
    this.options = options;
  }

  async mount(container: HTMLElement): Promise<void> {
    this.currentStatus = "loading";
    try {
      const gl = await import("maplibre-gl");
      this.attach(new gl.Map({ container, style: this.options.style }));
    } catch (error) {
      this.currentStatus = "failed";
      throw error;
    }
  }

  unmount(): void {
    const map = this.map;
    this.map = undefined;
    this.pending = undefined;
    this.currentStatus = "loading";
    map?.remove();
  }

  status(): MapSurfaceStatus {
    return this.currentStatus;
  }

  syncPoints(points: readonly Point[], firstSymbolId: string | undefined): void {
    if (this.map === undefined || this.currentStatus !== "ready") {
      this.pending = { points, firstSymbolId };
      return;
    }
    applyPoints(this.map, points, firstSymbolId);
  }

  focus(target: MapFocusTarget): void {
    const center = { lng: target.center[0], lat: target.center[1] };
    this.map?.flyTo({ center, zoom: target.zoom, essential: true });
  }

  fitBounds(bounds: MapBoundsTarget): void {
    this.map?.fitBounds([[bounds.west, bounds.south], [bounds.east, bounds.north]]);
  }

  private attach(map: MapLibreMap): void {
    this.map = map;
    map.on("load", this.handleLoad);
    map.on("error", this.handleError);
  }

  private readonly handleLoad = (): void => {
    this.currentStatus = "ready";
    this.applyPending();
  };

  private readonly handleError = (): void => {
    this.currentStatus = "failed";
  };

  private applyPending(): void {
    const pending = this.pending;
    this.pending = undefined;
    if (pending !== undefined && this.map !== undefined) applyPoints(this.map, pending.points, pending.firstSymbolId);
  }
}

function applyPoints(map: MapLibreMap, points: readonly Point[], firstSymbolId: string | undefined): void {
  const data = lineFeature(points);
  const source = map.getSource(ITINERARY_SOURCE_ID);
  if (isGeoJsonSource(source)) void source.setData(data);
  else map.addSource(ITINERARY_SOURCE_ID, { type: "geojson", data });
  if (map.getLayer(ITINERARY_LINE_LAYER_ID) === undefined) map.addLayer(lineLayer(), firstSymbolId);
}

function isGeoJsonSource(source: Source | undefined): source is GeoJSONSource {
  return source !== undefined && "setData" in source;
}

function lineLayer() {
  return {
    id: ITINERARY_LINE_LAYER_ID,
    type: "line" as const,
    source: ITINERARY_SOURCE_ID,
    paint: { "line-color": "#c03a2b", "line-width": 4 },
  };
}

function lineFeature(points: readonly Point[]) {
  const coordinates = points.map((point) => [point.longitude, point.latitude]);
  const features = coordinates.length < 2 ? [] : [{
    type: "Feature" as const,
    properties: {},
    geometry: { type: "LineString" as const, coordinates },
  }];
  return { type: "FeatureCollection" as const, features };
}
