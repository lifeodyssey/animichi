/**
 * `PointMapCanvas` — the Tier-1 map surface of the pilgrimage Stage. Pure
 * props only: the host hands in the clusters, the optional `MapSurfacePort`
 * adapter, and the selection callbacks; nothing here fetches, stores, or
 * touches MapLibre (the seam guard machine-enforces that boundary).
 *
 * The accessible Point list is ALWAYS rendered next to the canvas — it is
 * the synchronized fallback the map never replaces: numbered in stop order,
 * `aria-current="location"` on the selected Point, keyboard-reachable, and
 * every selection both reports upward and focuses the mounted map.
 */

import { useEffect, useMemo, useRef } from "react";
import { SchematicCartography } from "../../components/ui/SchematicCartography";
import { StateNotice } from "../../components/ui/StateNotice";
import { MAP_ATTRIBUTION } from "../../lib/map/map-style";
import { cn } from "../../lib/utils";
import type { MapBoundsTarget, MapFocusTarget, MapPadding, MapSurfacePort, MapSurfaceStatus } from "../../platform/ports";
import type { Point } from "@animichi/contract";
import type { PointClusterView } from "../itinerary-session/contract";
import {
  boundsOfPoints,
  distinctClusterPoints,
  focusTargetFor,
  schematicMarkersOf,
} from "./lib/clusters";
import type { SchematicInset, SchematicMarkerView } from "./lib/clusters";
import { AccessiblePointList } from "./PointMapList";

export type PointMapCanvasLabels = Readonly<{
  mapLabel: string;
  listLabel: string;
  loadingLabel: string;
  errorTitle: string;
  errorHint: string;
  retryLabel: string;
  emptyTitle: string;
  emptyHint: string;
}>;

export type PointMapCanvasProps = Readonly<{
  clusters: readonly PointClusterView[];
  selectedPointId?: string;
  mapSurface?: MapSurfacePort;
  mapStatus?: MapSurfaceStatus;
  firstSymbolId?: string;
  loading?: boolean;
  error?: string;
  onSelectPoint?: (pointId: string) => void;
  onRetry?: () => void;
  /** Keep the synchronized accessible point list visually hidden until
   * keyboard-focused (full-bleed desktop canvas posture). */
  visuallyHiddenList?: boolean;
  /** Reserve the bottom-right for the floating Act 2 gallery postcard: fits
   * and schematic pins stay in the upper-left visible map zone. */
  postcardOpen?: boolean;
  labels: PointMapCanvasLabels;
  className?: string;
}>;

/** One mount's bookkeeping: the surface resolved its mount, the bounds fit ran, which point currently holds the focus. */
interface MountBookkeeping {
  mounted: boolean;
  fitted: boolean;
  focusedPointId: string | undefined;
}

function useLatestRef<T>(value: T): Readonly<{ current: T }> {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

const POSTCARD_OPEN_INSET: SchematicInset = { left: 0.08, top: 0.12, right: 0.56, bottom: 0.48 };

/** Pixels the map fit reserves when the Act 2 postcard floats bottom-right. */
function postcardPaddingOf(container: HTMLElement | null): MapPadding {
  const width = container?.clientWidth !== undefined && container.clientWidth > 0 ? container.clientWidth : 900;
  const height = container?.clientHeight !== undefined && container.clientHeight > 0 ? container.clientHeight : 720;
  const cardWidth = width >= 1280 ? 448 : 392, cardHeight = width >= 1280 ? 330 : 306;
  return { top: 64, left: 28, right: Math.max(24, Math.min(width - 120, cardWidth + 28)), bottom: Math.max(24, Math.min(height - 130, cardHeight + 28)) };
}

function fitTargetOf(points: readonly Point[], container: HTMLElement | null, postcardOpen: boolean): MapBoundsTarget | undefined {
  const bounds = boundsOfPoints(points);
  if (bounds === undefined || !postcardOpen) return bounds;
  return { ...bounds, padding: postcardPaddingOf(container) };
}

function focusTargetOf(point: Point, container: HTMLElement | null, postcardOpen: boolean): MapFocusTarget {
  const target = focusTargetFor(point);
  return postcardOpen ? { ...target, padding: postcardPaddingOf(container) } : target;
}

/* The mount effect keys ONLY on the port identity and the container: prop
 * updates (points, selection, firstSymbolId) NEVER remount the long-lived
 * surface — they flow through the sync/focus effects and the refs below.
 * Every arm carries a monotonic generation plus its own disposed/resolved
 * flags, so a stale or rejected mount can never tear down a newer live one
 * and never produces an unhandled rejection. */
function useMapMount(canvasRef: Readonly<{ current: HTMLDivElement | null }>, mapSurface: MapSurfacePort | undefined, bookkeeping: { current: MountBookkeeping }, genRef: { current: number }, pointsRef: Readonly<{ current: readonly Point[] }>, firstSymbolIdRef: Readonly<{ current: string | undefined }>, selectedPointIdRef: Readonly<{ current: string | undefined }>, postcardOpenRef: Readonly<{ current: boolean }>): void {
  useEffect(() => {
    if (mapSurface === undefined || canvasRef.current === null) return undefined;
    const refs = { pointsRef, firstSymbolIdRef, selectedPointIdRef, canvasRef, postcardOpenRef };
    return armMapMount(mapSurface, canvasRef.current, bookkeeping, genRef, refs);
  }, [mapSurface, canvasRef, bookkeeping, genRef, pointsRef, firstSymbolIdRef, selectedPointIdRef, postcardOpenRef]);
}

interface MapRefs {
  readonly pointsRef: Readonly<{ current: readonly Point[] }>;
  readonly firstSymbolIdRef: Readonly<{ current: string | undefined }>;
  readonly selectedPointIdRef: Readonly<{ current: string | undefined }>;
  readonly canvasRef: Readonly<{ current: HTMLDivElement | null }>;
  readonly postcardOpenRef: Readonly<{ current: boolean }>;
}

/** Resolve one mount arm: sync the LATEST points, then replay the selection or fit the bounds — exactly one initial positioning. */
function settleMountedArm(mapSurface: MapSurfacePort, bookkeeping: { current: MountBookkeeping }, refs: MapRefs): void {
  bookkeeping.current = { ...bookkeeping.current, mounted: true };
  syncMapPoints(mapSurface, refs.firstSymbolIdRef.current, refs, bookkeeping);
  focusSelectedPoint(mapSurface, refs, bookkeeping);
}

function resolveMapArm(mapSurface: MapSurfacePort, arm: { disposed: boolean; resolved: boolean; gen: number }, bookkeeping: { current: MountBookkeeping }, genRef: { current: number }, refs: MapRefs): void {
  arm.resolved = true;
  if (!arm.disposed) {
    settleMountedArm(mapSurface, bookkeeping, refs);
    return;
  }
  if (genRef.current === arm.gen) mapSurface.unmount();
}

function armMapMount(mapSurface: MapSurfacePort, container: HTMLDivElement, bookkeeping: { current: MountBookkeeping }, genRef: { current: number }, refs: MapRefs): () => void {
  const arm = { disposed: false, resolved: false, gen: genRef.current + 1 };
  genRef.current = arm.gen;
  void mapSurface.mount(container).then(() => { resolveMapArm(mapSurface, arm, bookkeeping, genRef, refs); }).catch(() => undefined);
  return cleanupMapArm(mapSurface, arm, bookkeeping, genRef);
}

/* Cleanup only tears down a mount THIS arm actually resolved — an in-flight
 * arm is left to its resolution path, which unmounts only when no newer arm
 * superseded it (never a StrictMode second mount). */
function cleanupMapArm(mapSurface: MapSurfacePort, arm: { disposed: boolean; resolved: boolean; gen: number }, bookkeeping: { current: MountBookkeeping }, genRef: { current: number }): () => void {
  return () => {
    arm.disposed = true;
    bookkeeping.current = { mounted: false, fitted: false, focusedPointId: undefined };
    if (arm.resolved && genRef.current === arm.gen) mapSurface.unmount();
  };
}

/* Points sync + the one initial bounds fit: the fit happens exactly once
 * per mount, on the first sync that carries points; an explicit selection
 * focus after that is the visitor's own command and always wins. */
function useMapSync(mapSurface: MapSurfacePort | undefined, pointsSignature: string, selectedPointId: string | undefined, firstSymbolId: string | undefined, refs: MapRefs, bookkeeping: { current: MountBookkeeping }): void {
  useEffect(() => {
    syncMapPoints(mapSurface, firstSymbolId, refs, bookkeeping);
  }, [mapSurface, pointsSignature, selectedPointId, firstSymbolId, refs, bookkeeping]);
}

/* An unknown or stale selection is NO selection for positioning: only a
 * selectedPointId that resolves to a point actually plotted suppresses the
 * bounds fit — anything else must let the fit position the map. */
function selectionIsPlotted(selectedPointId: string | undefined, points: readonly Point[]): boolean {
  return selectedPointId !== undefined && points.some((point) => point.id === selectedPointId);
}

function syncMapPoints(mapSurface: MapSurfacePort | undefined, firstSymbolId: string | undefined, refs: MapRefs, bookkeeping: { current: MountBookkeeping }): void {
  if (mapSurface === undefined || !bookkeeping.current.mounted) return;
  const points = refs.pointsRef.current;
  const selectedPointId = refs.selectedPointIdRef.current;
  mapSurface.syncPoints(points, firstSymbolId, selectedPointId);
  if (bookkeeping.current.fitted || points.length === 0 || selectionIsPlotted(selectedPointId, points)) return;
  const target = fitTargetOf(points, refs.canvasRef.current, refs.postcardOpenRef.current);
  if (target !== undefined) mapSurface.fitBounds(target);
  bookkeeping.current = { ...bookkeeping.current, fitted: true };
}

/* A cleared selection hands positioning back to the bounds fit — but only
 * when the fit never ran (an initial plotted selection suppressed it); the
 * focus bookkeeping resets so re-selecting the same point refocuses. */
function fitWhenSelectionCleared(mapSurface: MapSurfacePort | undefined, refs: MapRefs, bookkeeping: { current: MountBookkeeping }): void {
  if (mapSurface === undefined || refs.selectedPointIdRef.current !== undefined || !bookkeeping.current.mounted) return;
  bookkeeping.current = { ...bookkeeping.current, focusedPointId: undefined };
  const points = refs.pointsRef.current;
  if (bookkeeping.current.fitted || points.length === 0) return;
  const target = fitTargetOf(points, refs.canvasRef.current, refs.postcardOpenRef.current);
  if (target !== undefined) mapSurface.fitBounds(target);
  bookkeeping.current = { ...bookkeeping.current, fitted: true };
}

function useSelectionFocus(mapSurface: MapSurfacePort | undefined, selectedPointId: string | undefined, pointsSignature: string, refs: MapRefs, bookkeeping: { current: MountBookkeeping }): void {
  useEffect(() => {
    focusSelectedPoint(mapSurface, refs, bookkeeping);
    fitWhenSelectionCleared(mapSurface, refs, bookkeeping);
  }, [mapSurface, selectedPointId, pointsSignature, refs, bookkeeping]);
}

/* Focus replays exactly once per distinct plotted point — the bookkeeping
 * remembers which point currently holds the focus, so a points-array churn
 * that still resolves to the SAME point never re-focuses redundantly. */
function focusSelectedPoint(mapSurface: MapSurfacePort | undefined, refs: MapRefs, bookkeeping: { current: MountBookkeeping }): void {
  const selectedPointId = refs.selectedPointIdRef.current;
  if (mapSurface === undefined || selectedPointId === undefined || !bookkeeping.current.mounted) return;
  const point = refs.pointsRef.current.find((candidate) => candidate.id === selectedPointId);
  if (point === undefined || bookkeeping.current.focusedPointId === point.id) return;
  mapSurface.focus(focusTargetOf(point, refs.canvasRef.current, refs.postcardOpenRef.current));
  bookkeeping.current = { ...bookkeeping.current, focusedPointId: point.id };
}

function canvasNoticeOf(props: PointMapCanvasProps, pointCount: number): "error" | "empty" | "loading" | undefined {
  if (props.error !== undefined) return "error";
  if (pointCount > 0) return undefined;
  return props.loading === true ? "loading" : "empty";
}

function canvasNoticeBody(props: PointMapCanvasProps, notice: string) {
  const { labels, onRetry } = props;
  if (notice === "error") return <StateNotice state="error" title={labels.errorTitle} hint={labels.errorHint} retryLabel={labels.retryLabel} onRetry={onRetry} className="m-4" />;
  return <StateNotice state="loading" label={labels.loadingLabel} rows={2} className="m-4" />;
}

/* The absolute inset-0 map layer precedes the notice in document order and
 * wins every pointer event at default stacking — the overlay must lift itself
 * above it or the Retry button is visually present but physically dead. */
function CanvasNotice({ props, pointCount }: Readonly<{ props: PointMapCanvasProps; pointCount: number }>) {
  const notice = canvasNoticeOf(props, pointCount);
  if (notice === undefined) return null;
  if (notice === "empty") return null;
  return <div className="relative z-10 flex w-full items-center justify-center">{canvasNoticeBody(props, notice)}</div>;
}

function MapFailedHint({ props, pointCount }: Readonly<{ props: PointMapCanvasProps; pointCount: number }>) {
  if (props.mapStatus !== "failed" || pointCount === 0) return null;
  return <p role="status" className="absolute bottom-3 left-3 rounded-full bg-surface px-3 py-1 text-caption text-ink-secondary">{props.labels.errorHint}</p>;
}

function MapAttribution() {
  return <p data-map-attribution="" className="pointer-events-none absolute right-4 top-4 z-[var(--z-panel)] rounded-full bg-surface/90 px-2.5 py-1 text-[11px] leading-4 text-ink-secondary backdrop-blur-[6px]">{MAP_ATTRIBUTION}</p>;
}

function canvasRegionClass(hasPoints: boolean): string {
  return cn("relative min-h-48 grow bg-surface-subtle sm:min-h-0", hasPoints ? "" : "flex items-center justify-center");
}

function signatureOf(points: readonly Point[]): string {
  return points.map((point) => `${point.id}@${String(point.longitude)},${String(point.latitude)}#${point.name}/${point.title ?? ""}/${point.bangumi_id}`).join("|");
}

/* The latest values live in stable refs — the wiring record is rebuilt per
 * render but the effect deps below read only those refs, so nothing here can
 * ever remount the surface. */
function useMapWiring(props: PointMapCanvasProps, points: readonly Point[], canvasRef: Readonly<{ current: HTMLDivElement | null }>, bookkeeping: { current: MountBookkeeping }): void {
  const genRef = useRef(0);
  const pointsRef = useLatestRef(points);
  const firstSymbolIdRef = useLatestRef(props.firstSymbolId);
  const selectedPointIdRef = useLatestRef(props.selectedPointId);
  const postcardOpenRef = useLatestRef(props.postcardOpen === true);
  const refs = useMemo<MapRefs>(() => ({ pointsRef, firstSymbolIdRef, selectedPointIdRef, canvasRef, postcardOpenRef }), [pointsRef, firstSymbolIdRef, selectedPointIdRef, canvasRef, postcardOpenRef]);
  useMapMount(canvasRef, props.mapSurface, bookkeeping, genRef, pointsRef, firstSymbolIdRef, selectedPointIdRef, postcardOpenRef);
  useMapSync(props.mapSurface, signatureOf(points), props.selectedPointId, props.firstSymbolId, refs, bookkeeping); useSelectionFocus(props.mapSurface, props.selectedPointId, signatureOf(points), refs, bookkeeping);
}

/* A merged stop-run badge carries every stop number in its label, so the
 * active lookup reads the selection's 1-based stop position against the
 * badge label — merged or not, the selected stop's pin is the one that
 * lights up. */
function activeMarkerIndexOf(markers: readonly SchematicMarkerView[], points: readonly Point[], selectedPointId: string | undefined): number {
  if (selectedPointId === undefined) return 0;
  const stop = points.findIndex((point) => point.id === selectedPointId) + 1;
  if (stop === 0) return -1;
  return markers.findIndex((marker) => marker.label.split(",").some((run) => {
    const [head, tail] = run.split("–").map(Number);
    return head !== undefined && stop >= head && stop <= (tail ?? head);
  }));
}

function SchematicPreview({ points, selectedPointId, postcardOpen }: Readonly<{ points: readonly Point[]; selectedPointId: string | undefined; postcardOpen: boolean }>) {
  const markers = schematicMarkersOf(points, postcardOpen ? POSTCARD_OPEN_INSET : undefined);
  return (
    <div aria-hidden="true" className="absolute inset-0 overflow-hidden bg-surface-subtle">
      <SchematicCartography markers={markers} activeIndex={activeMarkerIndexOf(markers, points, selectedPointId)} />
    </div>
  );
}

/* The schematic preview carries the numbered stop pins + route order on a
 * clean, structured Kyoto cartography when there is no live map port or the
 * port failed. A live MapLibre canvas is never covered by it. */
function schematicOf(props: PointMapCanvasProps, points: readonly Point[]) {
  if (points.length === 0) return null;
  const fallback = props.mapSurface === undefined || props.mapStatus === "failed";
  return fallback ? <SchematicPreview points={points} selectedPointId={props.selectedPointId} postcardOpen={props.postcardOpen === true} /> : null;
}

function SchematicLayer({ props, points }: Readonly<{ props: PointMapCanvasProps; points: readonly Point[] }>) {
  const schematic = schematicOf(props, points);
  if (schematic === null) return null;
  return <>{schematic}</>;
}

function CanvasRegion({ props, points, canvasRef }: Readonly<{ props: PointMapCanvasProps; points: readonly Point[]; canvasRef: Readonly<{ current: HTMLDivElement | null }> }>) {
  return (
    <div className={canvasRegionClass(points.length > 0)}>
      <div ref={canvasRef} role="application" aria-label={props.labels.mapLabel} style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} className="absolute inset-0" /><SchematicLayer props={props} points={points} /><CanvasNotice props={props} pointCount={points.length} /><MapFailedHint props={props} pointCount={points.length} /><MapAttribution />
    </div>
  );
}

function pointListOf(props: PointMapCanvasProps, points: readonly Point[]) {
  if (points.length === 0) return null;
  return <AccessiblePointList points={points} selectedPointId={props.selectedPointId} onSelectPoint={props.onSelectPoint} listLabel={props.labels.listLabel} visuallyHidden={props.visuallyHiddenList === true} />;
}

function pointMapCanvasBody(props: PointMapCanvasProps, points: readonly Point[], canvasRef: Readonly<{ current: HTMLDivElement | null }>) {
  return (
    <>
      <CanvasRegion props={props} points={points} canvasRef={canvasRef} />
      {pointListOf(props, points)}
    </>
  );
}

export function PointMapCanvas(props: PointMapCanvasProps) {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const bookkeeping = useRef<MountBookkeeping>({ mounted: false, fitted: false, focusedPointId: undefined });
  const points = distinctClusterPoints(props.clusters);
  useMapWiring(props, points, canvasRef, bookkeeping);
  const shellClass = cn("min-w-0 flex flex-col overflow-hidden rounded-2xl border border-hairline bg-surface sm:flex-row", props.className);
  return (
    <section className={shellClass}>{pointMapCanvasBody(props, points, canvasRef)}</section>
  );
}
