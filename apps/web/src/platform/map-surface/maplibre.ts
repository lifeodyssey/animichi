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
  /** Per-locale MapLibre UI strings (the canvas accessible name, control titles). */
  readonly locale?: Record<string, string>;
}

interface PendingPoints {
  readonly points: readonly Point[];
  readonly firstSymbolId: string | undefined;
  readonly selectedPointId: string | undefined;
  /** Optional sRGB tint for the dashed leg line — the dynamic per-work accent
   * resolved by the host; absent, the line keeps the inari red of every
   * persistent-stage map. */
  readonly routeColor?: string;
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

/** Keep requested padding inside the live canvas budget so a tiny/short
 * container never makes MapLibre abort the fit and stay at world zoom. */
function clampPadding(padding: MapPadding, width: number, height: number): MapPadding {
  const maxHorizontal = Math.floor(width * 0.55);
  const maxVertical = Math.floor(height * 0.55);
  const left = Math.min(Math.max(0, padding.left), 48, Math.floor(maxHorizontal * 0.3));
  const right = Math.max(0, Math.min(padding.right, Math.floor(width * 0.34), maxHorizontal - left));
  const top = Math.min(Math.max(0, padding.top), 72, Math.floor(maxVertical * 0.35));
  const bottom = Math.max(0, Math.min(padding.bottom, Math.floor(height * 0.36), maxVertical - top));
  return { top, left, right, bottom };
}

const FIT_MAX_ZOOM = 16;

function fitOptions(padding: MapPadding | undefined, width: number, height: number): { padding?: MapPadding; maxZoom: number; animate: false; absolutePadding: true } {
  const clamped = padding === undefined ? undefined : clampPadding(padding, width, height);
  return { maxZoom: FIT_MAX_ZOOM, animate: false, absolutePadding: true, ...(clamped === undefined ? {} : { padding: clamped }) };
}

function focusOptions(target: MapFocusTarget, width?: number, height?: number) {
  const padding = target.padding === undefined || width === undefined || height === undefined ? target.padding : clampPadding(target.padding, width, height);
  return {
    center: { lng: target.center[0], lat: target.center[1] },
    zoom: target.zoom,
    essential: true,
    ...(padding === undefined ? {} : { padding }),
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
  private container: HTMLElement | undefined;
  private resizeObserver: ResizeObserver | undefined;
  private pendingFit: MapBoundsTarget | undefined;
  private pendingFocus: MapFocusTarget | undefined;
  private mounting: Promise<void> | undefined;

  constructor(options: MapLibreSurfaceOptions) {
    this.options = options;
  }

  mount(container: HTMLElement): Promise<void> {
    if (this.mounting !== undefined) return this.mounting;
    this.currentStatus = "loading";
    const run = this.mountMap(container).catch((error: unknown) => { this.currentStatus = "failed"; throw error; }).finally(() => { if (this.mounting === run) this.mounting = undefined; });
    this.mounting = run;
    return run;
  }

  private async mountMap(container: HTMLElement): Promise<void> {
    const gl = await import("maplibre-gl");
    await configureGl(gl, this.options.style);
    this.gl = gl;
    this.container = container;
    const localization = this.options.locale === undefined ? {} : { locale: this.options.locale };
    this.attach(new gl.Map({ container, style: this.options.style, attributionControl: false, ...localization }), container);
  }

  unmount(): void {
    this.clearMarkers();
    this.resizeObserver?.disconnect();
    this.resizeObserver = undefined;
    const map = this.map;
    this.resetState();
    map?.remove();
  }

  private resetState(): void {
    this.map = undefined;
    this.gl = undefined;
    this.container = undefined;
    this.pending = undefined;
    this.pendingFit = undefined;
    this.pendingFocus = undefined;
    this.currentStatus = "loading";
  }

  status(): MapSurfaceStatus {
    return this.currentStatus;
  }

  syncPoints(points: readonly Point[], firstSymbolId: string | undefined, selectedPointId?: string, routeColor?: string): void {
    if (this.map === undefined || this.gl === undefined || this.currentStatus !== "ready") {
      this.pending = { points, firstSymbolId, selectedPointId, routeColor };
      return;
    }
    applyPoints(this.map, this.gl, { points, firstSymbolId, selectedPointId, routeColor }, this.markers);
  }

  focus(target: MapFocusTarget): void {
    this.pendingFit = undefined;
    if (this.currentStatus === "ready" && this.map !== undefined && this.hasSize()) {
      this.pendingFocus = undefined;
      this.applyFocus(target);
      return;
    }
    this.pendingFocus = target;
  }

  fitBounds(bounds: MapBoundsTarget): void {
    this.pendingFocus = undefined;
    if (this.currentStatus === "ready" && this.map !== undefined && this.hasSize()) {
      this.pendingFit = undefined;
      this.applyFit(bounds);
      return;
    }
    this.pendingFit = bounds;
  }

  private attach(map: MapLibreMap, container: HTMLElement): void {
    this.map = map;
    map.on("load", this.handleLoad);
    map.on("error", this.handleError);
    map.on("moveend", this.publishZoom);
    map.on("idle", this.publishZoom);
    if (typeof ResizeObserver === "undefined") return;
    this.resizeObserver = new ResizeObserver(() => { this.handleResize(); });
    this.resizeObserver.observe(container);
  }

  private hasSize(): boolean {
    return this.container !== undefined && this.container.clientWidth > 0 && this.container.clientHeight > 0;
  }

  private resizeMap(): void {
    this.map?.resize();
  }

  private applyFocus(target: MapFocusTarget): void {
    const container = this.container;
    this.map?.flyTo(focusOptions(target, container?.clientWidth, container?.clientHeight));
  }

  private applyFit(bounds: MapBoundsTarget): void {
    const map = this.map;
    const container = this.container;
    if (map === undefined || container === undefined) return;
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (width <= 0 || height <= 0) return;
    const corners: [[number, number], [number, number]] = [[bounds.west, bounds.south], [bounds.east, bounds.north]];
    map.fitBounds(corners, fitOptions(bounds.padding, width, height));
  }

  private replayPendingFit(): void {
    const fit = this.pendingFit;
    if (fit === undefined || !this.hasSize()) return;
    this.pendingFit = undefined;
    this.resizeMap();
    this.applyFit(fit);
  }

  private replayPendingFocus(): void {
    const focus = this.pendingFocus;
    if (focus === undefined || !this.hasSize()) return;
    this.pendingFocus = undefined;
    this.resizeMap();
    this.applyFocus(focus);
  }

  private handleResize(): void {
    if (!this.hasSize()) return;
    this.resizeMap();
    this.replayPendingFit();
    this.replayPendingFocus();
  }

  private readonly publishZoom = (): void => {
    const map = this.map;
    const container = this.container;
    if (map === undefined || container === undefined) return;
    const reader = map as { getZoom?: () => number };
    const zoom = typeof reader.getZoom === "function" ? reader.getZoom() : undefined;
    if (typeof zoom === "number" && Number.isFinite(zoom)) container.dataset.mapZoom = zoom.toFixed(2);
  };

  private clearMarkers(): void {
    for (const marker of this.markers.values()) marker.remove();
    this.markers.clear();
  }

  private readonly handleLoad = (): void => {
    this.currentStatus = "ready";
    if (this.hasSize()) this.resizeMap();
    this.applyPending();
    this.replayPendingFit();
    this.replayPendingFocus();
    this.publishZoom();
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
    width: "24px", height: "24px", borderRadius: "999px", display: "grid", placeItems: "center",
    background: active ? "var(--v4-accent, var(--color-accent, #BA2C25))" : "var(--color-surface, #ffffff)",
    color: active ? "var(--v4-on-accent, var(--color-on-accent, #ffffff))" : "var(--color-text, #23211f)",
    border: active ? "2px solid var(--color-surface, #ffffff)" : "1.5px solid var(--color-text, #23211f)",
    fontSize: "12px", fontWeight: "700", lineHeight: "1", pointerEvents: "none",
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

function placeMarker(map: MapLibreMap, Marker: MapLibreGl["Marker"], point: Point, index: number, activeId: string | undefined, markers: Map<string, MapLibreMarker>): void {
  const element = markerElement(point, index + 1, point.id === activeId);
  markers.set(point.id, new Marker({ element, anchor: "center" }).setLngLat([point.longitude, point.latitude]).addTo(map));
}

function syncMarkers(map: MapLibreMap, gl: MapLibreGl, pending: PendingPoints, markers: Map<string, MapLibreMarker>): void {
  const Marker = markerCtor(gl);
  if (Marker === undefined) return;
  for (const marker of markers.values()) marker.remove();
  markers.clear();
  const activeId = pending.selectedPointId ?? pending.points[0]?.id;
  pending.points.forEach((point, index) => { placeMarker(map, Marker, point, index, activeId, markers); });
}

function firstSymbolLayerId(map: MapLibreMap): string | undefined {
  if (typeof map.getStyle !== "function") return undefined;
  return map.getStyle().layers.find((layer) => layer.type === "symbol")?.id;
}

function syncLineSource(map: MapLibreMap, points: readonly Point[]): void {
  const data = lineFeature(points);
  const source = map.getSource(ITINERARY_SOURCE_ID);
  if (isGeoJsonSource(source)) void source.setData(data);
  else map.addSource(ITINERARY_SOURCE_ID, { type: "geojson", data });
}

function syncLineLayer(map: MapLibreMap, color: string, beforeId: string | undefined): void {
  if (map.getLayer(ITINERARY_LINE_LAYER_ID) === undefined) {
    map.addLayer(lineLayer(color), beforeId ?? firstSymbolLayerId(map));
  } else if (typeof map.setPaintProperty === "function") {
    map.setPaintProperty(ITINERARY_LINE_LAYER_ID, "line-color", color);
  }
}

function applyPoints(map: MapLibreMap, gl: MapLibreGl, pending: PendingPoints, markers: Map<string, MapLibreMarker>): void {
  syncLineSource(map, pending.points);
  syncLineLayer(map, pending.routeColor ?? ROUTE_INK, pending.firstSymbolId);
  syncMarkers(map, gl, pending, markers);
}

function isGeoJsonSource(source: Source | undefined): source is GeoJSONSource {
  return source !== undefined && "setData" in source;
}

function lineLayer(color: string) {
  return {
    id: ITINERARY_LINE_LAYER_ID,
    type: "line" as const,
    source: ITINERARY_SOURCE_ID,
    paint: { "line-color": color, "line-width": 4, "line-dasharray": [2, 1.5] },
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
