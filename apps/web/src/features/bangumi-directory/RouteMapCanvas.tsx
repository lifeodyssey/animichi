/**
 * `RouteMapCanvas` — the `/routes/$routeId` route overview map: mounts the
 * single browser `MapSurfacePort` (MapLibre in the browser; nothing in
 * jsdom / non-WebGL shells), plots every stop as a numbered marker with the
 * dashed vermilion leg line, and fits the bounds in the upper-left zone so
 * the floating 9:16 share card never covers a pin.
 */

import { useEffect, useRef } from "react";
import type { RefObject } from "react";
import type { Point } from "@animichi/contract";
import type { Locale } from "../../i18n/locales";
import { mapUiLocale } from "../../lib/map/map-locale";
import type { MapBoundsTarget, MapPadding, MapSurfacePort } from "../../platform/ports";

export type RouteMapCanvasProps = Readonly<{
  points: readonly Point[];
  label: string;
  locale: Locale;
}>;

async function loadSurface(locale: Locale): Promise<MapSurfacePort> {
  const [{ createMapLibreSurfaceAdapter }, { createMapStyleInput }] = await Promise.all([
    import("../../platform/map-surface/maplibre"),
    import("../../lib/map/map-style"),
  ]);
  return createMapLibreSurfaceAdapter({ style: createMapStyleInput("pmtiles"), locale: mapUiLocale(locale) });
}

function paddingFor(width: number): MapPadding {
  return width >= 1024 ? { top: 48, left: 28, right: 420, bottom: 28 } : { top: 10, left: 10, right: 10, bottom: 10 };
}

function boundsFor(points: readonly Point[]): MapBoundsTarget {
  const lats = points.map((point) => point.latitude);
  const lngs = points.map((point) => point.longitude);
  const centerLat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const centerLng = (Math.min(...lngs) + Math.max(...lngs)) / 2;
  const halfLat = Math.max((Math.max(...lats) - Math.min(...lats)) * 0.53, 0.0012);
  const halfLng = Math.max((Math.max(...lngs) - Math.min(...lngs)) * 0.53, 0.0016);
  return { west: centerLng - halfLng, south: centerLat - halfLat, east: centerLng + halfLng, north: centerLat + halfLat };
}

function canUseWebgl(): boolean {
  return typeof WebGL2RenderingContext !== "undefined";
}

function settleSurface(live: boolean, surface: MapSurfacePort, container: HTMLDivElement, points: readonly Point[]): void {
  if (!live) return;
  surface.syncPoints(points, undefined);
  const width = container.clientWidth > 0 ? container.clientWidth : 900;
  surface.fitBounds({ ...boundsFor(points), padding: paddingFor(width) });
}

interface MapRun {
  live: boolean;
  mounted: boolean;
  surface?: MapSurfacePort;
}

function startRouteMap(container: HTMLDivElement, points: readonly Point[], locale: Locale, run: MapRun): void {
  void loadSurface(locale).then(async (surface) => {
    run.surface = surface;
    await surface.mount(container);
    if (!run.live) { surface.unmount(); return; }
    run.mounted = true;
    settleSurface(run.live, surface, container, points);
  }).catch(() => undefined);
}

function stopRouteMap(run: MapRun): void {
  run.live = false;
  if (run.mounted) run.surface?.unmount();
}

function routeMapEffect(hostRef: RefObject<HTMLDivElement | null>, points: readonly Point[], locale: Locale): (() => void) | undefined {
  const container = hostRef.current;
  if (container === null || points.length === 0 || !canUseWebgl()) return undefined;
  const run: MapRun = { live: true, mounted: false };
  startRouteMap(container, points, locale, run);
  return () => { stopRouteMap(run); };
}

export function RouteMapCanvas({ points, label, locale }: RouteMapCanvasProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => routeMapEffect(hostRef, points, locale), [points, locale]);
  return <div ref={hostRef} role="img" aria-label={label} style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} className="absolute inset-0" />;
}
