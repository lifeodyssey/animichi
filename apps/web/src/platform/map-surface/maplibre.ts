/**
 * Browser MapSurfacePort adapter over maplibre-gl, dynamically imported
 * client-only. The engine owns the 60fps camera animation; this port only
 * receives discrete focus/fit commands. Every overlay layer inserts before
 * the first symbol layer so labels stay above data (`addLayer(itineraryLine)`),
 * and the numbered stop pins are DOM markers anchored to real coordinates.
 */

import "maplibre-gl/dist/maplibre-gl.css";
import bundledWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import type { GeoJSONSource, Map as MapLibreMap, Marker as MapLibreMarker, Source, StyleSpecification } from "maplibre-gl";
import type { Point } from "@animichi/contract";
import type {
  MapBoundsTarget,
  MapFocusTarget,
  MapPadding,
  MapSurfacePort,
  MapSurfaceStatus,
} from "../ports";

const ITINERARY_SOURCE_ID = "itinerary";
const ITINERARY_LINE_LAYER_ID = "itineraryLine";
const ROUTE_INK = "#BA2C25";

export interface MapLibreSurfaceOptions {
  /** Either a prebuilt style spec or a keyless style URL (OpenFreeMap). */
  readonly style: StyleSpecification | string;
}

interface PendingPoints {
  readonly points: readonly Point[];
  readonly firstSymbolId: string | undefined;
  readonly selectedPointId: string | undefined;
}

type MapLibreGl = typeof import("maplibre-gl");

function styleUsesPmtiles(style: StyleSpecification | string): boolean {
  if (typeof style === "string") return false;
  return Object.values(style.sources).some((source) => "url" in source && typeof source.url === "string" && source.url.startsWith("pmtiles://"));
}

async function configureGl(gl: MapLibreGl, style: StyleSpecification | string): Promise<void> {
  try {
    if (typeof gl.setWorkerUrl === "function") gl.setWorkerUrl(bundledWorkerUrl);
    if (!styleUsesPmtiles(style) || typeof gl.addProtocol !== "function") return;
    const { Protocol } = await import("pmtiles");
    gl.addProtocol("pmtiles", new Protocol({ metadata: true }).tile);
  } catch {
    /* Partial test doubles expose neither worker URL nor protocol hooks. */
  }
}

function fitOptions(padding: MapPadding | undefined): { padding: MapPadding } | undefined {
  return padding === undefined ? undefined : { padding };
}

function focusOptions(target: MapFocusTarget) {
  return {
    center: { lng: target.center[0], lat: target.center[1] },
    zoom: target.zoom,
    essential: true,
    ...(target.padding === undefined ? {} : { padding: target.padding }),
  };
}

/** Create the MapLibre-backed map surface (mounts client-side only). */
export function createMapLibreSurfaceAdapter(options: MapLibreSurfaceOptions): MapSurfacePort {
  return new MapLibreSurfaceAdapter(options);
}

class MapLibreSurfaceAdapter implements MapSurfacePort {
  private readonly options: MapLibreSurfaceOptions;
  private map: MapLibreMap | undefined;
  private gl: MapLibreGl | undefined;
  private readonly markers = new Map<string, MapLibreMarker>();
  private currentStatus: MapSurfaceStatus = "loading";
  private pending: PendingPoints | undefined;

  constructor(options: MapLibreSurfaceOptions) {
    this.options = options;
  }

  async mount(container: HTMLElement): Promise<void> {
    this.currentStatus = "loading";
    try { await this.mountMap(container); } catch (error) { this.currentStatus = "failed"; throw error; }
  }

  private async mountMap(container: HTMLElement): Promise<void> {
    const gl = await import("maplibre-gl");
    await configureGl(gl, this.options.style);
    this.gl = gl;
    this.attach(new gl.Map({ container, style: this.options.style, attributionControl: false }));
  }

  unmount(): void {
    this.clearMarkers();
    const map = this.map;
    this.map = undefined;
    this.gl = undefined;
    this.pending = undefined;
    this.currentStatus = "loading";
    map?.remove();
  }

  status(): MapSurfaceStatus {
    return this.currentStatus;
  }

  syncPoints(points: readonly Point[], firstSymbolId: string | undefined, selectedPointId?: string): void {
    if (this.map === undefined || this.gl === undefined || this.currentStatus !== "ready") {
      this.pending = { points, firstSymbolId, selectedPointId };
      return;
    }
    applyPoints(this.map, this.gl, { points, firstSymbolId, selectedPointId }, this.markers);
  }

  focus(target: MapFocusTarget): void {
    this.map?.flyTo(focusOptions(target));
  }

  fitBounds(bounds: MapBoundsTarget): void {
    const corners: [[number, number], [number, number]] = [[bounds.west, bounds.south], [bounds.east, bounds.north]];
    this.map?.fitBounds(corners, fitOptions(bounds.padding));
  }

  private attach(map: MapLibreMap): void {
    this.map = map;
    map.on("load", this.handleLoad);
    map.on("error", this.handleError);
  }

  private clearMarkers(): void {
    for (const marker of this.markers.values()) marker.remove();
    this.markers.clear();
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
    if (pending !== undefined && this.map !== undefined && this.gl !== undefined) {
      applyPoints(this.map, this.gl, pending, this.markers);
    }
  }
}

function markerStyle(active: boolean): Partial<CSSStyleDeclaration> {
  return {
    width: "26px", height: "26px", borderRadius: "999px", display: "grid", placeItems: "center",
    background: active ? "var(--color-accent, #BA2C25)" : "var(--color-surface, #ffffff)",
    color: active ? "var(--color-on-accent, #ffffff)" : "var(--color-text, #23211f)",
    border: active ? "2px solid var(--color-surface, #ffffff)" : "1.5px solid var(--color-text, #23211f)",
    fontSize: "13px", fontWeight: "700", lineHeight: "1", pointerEvents: "none",
    boxShadow: "var(--map-contact-shadow, 0 2px 4px rgb(0 0 0 / 0.26))",
  };
}

function markerElement(point: Point, label: number, active: boolean): HTMLElement {
  const element = document.createElement("span");
  element.dataset.mapPin = point.id;
  element.dataset.mapPinActive = active ? "true" : "false";
  element.setAttribute("aria-hidden", "true");
  element.textContent = String(label);
  Object.assign(element.style, markerStyle(active));
  return element;
}

function markerCtor(gl: MapLibreGl): MapLibreGl["Marker"] | undefined {
  try {
    return typeof gl.Marker === "function" ? gl.Marker : undefined;
  } catch {
    return undefined;
  }
}

function syncMarkers(map: MapLibreMap, gl: MapLibreGl, pending: PendingPoints, markers: Map<string, MapLibreMarker>): void {
  const Marker = markerCtor(gl);
  if (Marker === undefined) return;
  for (const marker of markers.values()) marker.remove();
  markers.clear();
  pending.points.forEach((point, index) => {
    const element = markerElement(point, index + 1, point.id === pending.selectedPointId);
    markers.set(point.id, new Marker({ element, anchor: "center" }).setLngLat([point.longitude, point.latitude]).addTo(map));
  });
}

function firstSymbolLayerId(map: MapLibreMap): string | undefined {
  if (typeof map.getStyle !== "function") return undefined;
  return map.getStyle().layers.find((layer) => layer.type === "symbol")?.id;
}

function applyPoints(map: MapLibreMap, gl: MapLibreGl, pending: PendingPoints, markers: Map<string, MapLibreMarker>): void {
  const data = lineFeature(pending.points);
  const source = map.getSource(ITINERARY_SOURCE_ID);
  if (isGeoJsonSource(source)) void source.setData(data);
  else map.addSource(ITINERARY_SOURCE_ID, { type: "geojson", data });
  if (map.getLayer(ITINERARY_LINE_LAYER_ID) === undefined) {
    map.addLayer(lineLayer(), pending.firstSymbolId ?? firstSymbolLayerId(map));
  }
  syncMarkers(map, gl, pending, markers);
}

function isGeoJsonSource(source: Source | undefined): source is GeoJSONSource {
  return source !== undefined && "setData" in source;
}

function lineLayer() {
  return {
    id: ITINERARY_LINE_LAYER_ID,
    type: "line" as const,
    source: ITINERARY_SOURCE_ID,
    paint: { "line-color": ROUTE_INK, "line-width": 4, "line-dasharray": [2, 1.5] },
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
