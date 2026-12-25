/**
 * `RouteMapCanvas` — the `/routes/$routeId` route overview map: mounts the
 * single browser `MapSurfacePort` (MapLibre in the browser; nothing in
 * jsdom / non-WebGL shells), plots every stop as a numbered marker with the
 * dashed leg line tinted in the route's dynamic accent, and fits the bounds
 * with a calm even margin — nothing floats over the cartography, so the
 * whole canvas is the visitor's to read.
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
  return width >= 1024 ? { top: 48, left: 48, right: 48, bottom: 40 } : { top: 12, left: 12, right: 12, bottom: 38 };
}

/* MapLibre paints in sRGB, so the dynamic `--v4-accent` oklch token cannot
 * go onto the line as a CSS reference: a probe element resolves the computed
 * color in the element tree the hue surface actually themes, and a
 * MutationObserver on `<html>` re-resolves it whenever the appearance or
 * theme attribute changes. An unresolvable probe (jsdom, headless doubles)
 * keeps the adapter's own inari fallback. */
/* A resolved paint is a computed color — Chromium returns the `oklch(...)`
 * form, which maplibre-gl's style spec parses natively (verified on the
 * pinned maplibre-gl 6.x / style-spec 27.x pair). Anything still carrying
 * the `var(` reference (jsdom and other CSS-less shells) is the unresolved
 * probe and must fall back to the adapter's own default. */
function isResolvedPaint(resolved: string | undefined): resolved is string {
  return resolved !== undefined && resolved !== "" && !resolved.includes("var(");
}

function resolveRouteColor(host: HTMLElement): string | undefined {
  const probe = host.ownerDocument.createElement("span");
  probe.style.color = "var(--v4-accent)";
  host.appendChild(probe);
  const resolved = host.ownerDocument.defaultView?.getComputedStyle(probe).color;
  probe.remove();
  return isResolvedPaint(resolved) ? resolved : undefined;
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

/* The pin spread probe: horizontal distance between the leftmost and
 * rightmost DOM stop pins as fitted, in CSS px — measured a frame after the
 * fit so the markers have settled. Data-only: the verification harness reads
 * it; nothing renders it, and a layout-less shell (jsdom) simply never sets
 * it. */
/* The spread that matters is the LONGEST axis: a north–south river walk
 * (Uji) spreads vertically, a cross-town route horizontally — either way the
 * pins must not collapse into one illegible clump. */
function pinSpreadOf(container: HTMLDivElement): number {
  const pins = container.querySelectorAll("[data-map-pin]");
  if (pins.length < 2) return 0;
  const rects = [...pins].map((pin) => pin.getBoundingClientRect());
  const xs = rects.map((rect) => rect.x).filter((x) => Number.isFinite(x));
  const ys = rects.map((rect) => rect.y).filter((y) => Number.isFinite(y));
  if (xs.length < 2 || ys.length < 2) return 0;
  return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
}

/* The markers only exist once the map's `load` applies the pending sync,
 * which a bare frame cannot predict — the probe re-measures across a bounded
 * handful of frames and settles on the first spread it can read. Data-only;
 * nothing visual depends on it, and it never loops past the cap. */
const PIN_SPREAD_PROBE_FRAME_CAP = 90;

function measurePinSpreadPx(container: HTMLDivElement, framesLeft: number = PIN_SPREAD_PROBE_FRAME_CAP): void {
  if (typeof requestAnimationFrame !== "function") return;
  requestAnimationFrame(() => {
    const spread = pinSpreadOf(container);
    if (spread > 0) { container.dataset.pinSpreadPx = String(Math.round(spread)); return; }
    if (framesLeft > 1 && container.isConnected) measurePinSpreadPx(container, framesLeft - 1);
  });
}

function settleSurface(live: boolean, surface: MapSurfacePort, container: HTMLDivElement, points: readonly Point[]): void {
  if (!live) return;
  surface.syncPoints(points, undefined, undefined, resolveRouteColor(container));
  const width = container.clientWidth > 0 ? container.clientWidth : 900;
  surface.fitBounds({ ...boundsFor(points), padding: paddingFor(width) });
  measurePinSpreadPx(container);
}

/* Appearance or theme toggles re-derive `--v4-accent` without remounting the
 * page, so the line color must re-resolve with them: a lightweight observer
 * on the root element's attribute pair, disconnected with the surface. */
function watchAccent(run: MapRun, container: HTMLDivElement, points: readonly Point[]): void {
  if (typeof MutationObserver !== "function") return;
  const root = container.ownerDocument.documentElement;
  const observer = new MutationObserver(() => {
    if (!run.live || run.surface === undefined) return;
    run.surface.syncPoints(points, undefined, undefined, resolveRouteColor(container));
  });
  observer.observe(root, { attributes: true, attributeFilter: ["data-appearance", "data-theme"] });
  run.accentObserver = observer;
}

interface MapRun {
  live: boolean;
  mounted: boolean;
  surface?: MapSurfacePort;
  accentObserver?: MutationObserver;
}

function startRouteMap(container: HTMLDivElement, points: readonly Point[], locale: Locale, run: MapRun): void {
  void loadSurface(locale).then(async (surface) => {
    run.surface = surface;
    await surface.mount(container);
    if (!run.live) { surface.unmount(); return; }
    run.mounted = true;
    settleSurface(run.live, surface, container, points);
    watchAccent(run, container, points);
  }).catch(() => undefined);
}

function stopRouteMap(run: MapRun): void {
  run.live = false;
  run.accentObserver?.disconnect();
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
