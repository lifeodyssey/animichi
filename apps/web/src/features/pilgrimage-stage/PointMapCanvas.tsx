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

import { useEffect, useRef } from "react";
import { StateNotice } from "../../components/ui/StateNotice";
import { MAP_ATTRIBUTION } from "../../lib/map/map-style";
import { cn } from "../../lib/utils";
import type { MapSurfacePort, MapSurfaceStatus } from "../../platform/ports";
import type { Point } from "@animichi/contract";
import type { PointClusterView } from "../itinerary-session/contract";
import {
  boundsOfPoints,
  distinctClusterPoints,
  focusTargetFor,
  schematicMarkersOf,
} from "./lib/clusters";
import type { SchematicMarkerView } from "./lib/clusters";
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

/* The mount effect keys ONLY on the port identity and the container: prop
 * updates (points, selection, firstSymbolId) NEVER remount the long-lived
 * surface — they flow through the sync/focus effects and the refs below.
 * Every arm carries a monotonic generation plus its own disposed/resolved
 * flags, so a stale or rejected mount can never tear down a newer live one
 * and never produces an unhandled rejection. */
function useMapMount(canvasRef: Readonly<{ current: HTMLDivElement | null }>, mapSurface: MapSurfacePort | undefined, bookkeeping: { current: MountBookkeeping }, genRef: { current: number }, pointsRef: Readonly<{ current: readonly Point[] }>, firstSymbolIdRef: Readonly<{ current: string | undefined }>, selectedPointIdRef: Readonly<{ current: string | undefined }>): void {
  useEffect(() => {
    if (mapSurface === undefined || canvasRef.current === null) return undefined;
    return armMapMount(mapSurface, canvasRef.current, bookkeeping, genRef, pointsRef, firstSymbolIdRef, selectedPointIdRef);
  }, [mapSurface, canvasRef, bookkeeping, genRef, pointsRef, firstSymbolIdRef, selectedPointIdRef]);
}

/** Resolve one mount arm: sync the LATEST points, then replay the selection or fit the bounds — exactly one initial positioning. */
function settleMountedArm(mapSurface: MapSurfacePort, bookkeeping: { current: MountBookkeeping }, pointsRef: Readonly<{ current: readonly Point[] }>, firstSymbolIdRef: Readonly<{ current: string | undefined }>, selectedPointIdRef: Readonly<{ current: string | undefined }>): void {
  bookkeeping.current = { ...bookkeeping.current, mounted: true };
  syncMapPoints(mapSurface, firstSymbolIdRef.current, pointsRef.current, bookkeeping, selectedPointIdRef.current);
  focusSelectedPoint(mapSurface, selectedPointIdRef.current, pointsRef.current, bookkeeping);
}

function resolveMapArm(mapSurface: MapSurfacePort, arm: { disposed: boolean; resolved: boolean; gen: number }, bookkeeping: { current: MountBookkeeping }, genRef: { current: number }, pointsRef: Readonly<{ current: readonly Point[] }>, firstSymbolIdRef: Readonly<{ current: string | undefined }>, selectedPointIdRef: Readonly<{ current: string | undefined }>): void {
  arm.resolved = true;
  if (!arm.disposed) {
    settleMountedArm(mapSurface, bookkeeping, pointsRef, firstSymbolIdRef, selectedPointIdRef);
    return;
  }
  if (genRef.current === arm.gen) mapSurface.unmount();
}

function armMapMount(mapSurface: MapSurfacePort, container: HTMLDivElement, bookkeeping: { current: MountBookkeeping }, genRef: { current: number }, pointsRef: Readonly<{ current: readonly Point[] }>, firstSymbolIdRef: Readonly<{ current: string | undefined }>, selectedPointIdRef: Readonly<{ current: string | undefined }>): () => void {
  const arm = { disposed: false, resolved: false, gen: genRef.current + 1 };
  genRef.current = arm.gen;
  void mapSurface.mount(container).then(() => { resolveMapArm(mapSurface, arm, bookkeeping, genRef, pointsRef, firstSymbolIdRef, selectedPointIdRef); }).catch(() => undefined);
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
function useMapSync(mapSurface: MapSurfacePort | undefined, pointsSignature: string, firstSymbolId: string | undefined, pointsRef: Readonly<{ current: readonly Point[] }>, bookkeeping: { current: MountBookkeeping }, selectedPointIdRef: Readonly<{ current: string | undefined }>): void {
  useEffect(() => {
    syncMapPoints(mapSurface, firstSymbolId, pointsRef.current, bookkeeping, selectedPointIdRef.current);
  }, [mapSurface, pointsSignature, firstSymbolId, pointsRef, bookkeeping, selectedPointIdRef]);
}

/* An unknown or stale selection is NO selection for positioning: only a
 * selectedPointId that resolves to a point actually plotted suppresses the
 * bounds fit — anything else must let the fit position the map. */
function selectionIsPlotted(selectedPointId: string | undefined, points: readonly Point[]): boolean {
  return selectedPointId !== undefined && points.some((point) => point.id === selectedPointId);
}

function syncMapPoints(mapSurface: MapSurfacePort | undefined, firstSymbolId: string | undefined, points: readonly Point[], bookkeeping: { current: MountBookkeeping }, selectedPointId: string | undefined): void {
  if (mapSurface === undefined || !bookkeeping.current.mounted) return;
  mapSurface.syncPoints(points, firstSymbolId);
  if (bookkeeping.current.fitted || points.length === 0 || selectionIsPlotted(selectedPointId, points)) return;
  const bounds = boundsOfPoints(points);
  if (bounds !== undefined) mapSurface.fitBounds(bounds);
  bookkeeping.current = { ...bookkeeping.current, fitted: true };
}

/* A cleared selection hands positioning back to the bounds fit — but only
 * when the fit never ran (an initial plotted selection suppressed it); the
 * focus bookkeeping resets so re-selecting the same point refocuses. */
function fitWhenSelectionCleared(mapSurface: MapSurfacePort | undefined, selectedPointId: string | undefined, points: readonly Point[], bookkeeping: { current: MountBookkeeping }): void {
  if (mapSurface === undefined || selectedPointId !== undefined || !bookkeeping.current.mounted) return;
  bookkeeping.current = { ...bookkeeping.current, focusedPointId: undefined };
  if (bookkeeping.current.fitted || points.length === 0) return;
  const bounds = boundsOfPoints(points);
  if (bounds !== undefined) mapSurface.fitBounds(bounds);
  bookkeeping.current = { ...bookkeeping.current, fitted: true };
}

function useSelectionFocus(mapSurface: MapSurfacePort | undefined, selectedPointId: string | undefined, pointsSignature: string, pointsRef: Readonly<{ current: readonly Point[] }>, bookkeeping: { current: MountBookkeeping }): void {
  useEffect(() => {
    focusSelectedPoint(mapSurface, selectedPointId, pointsRef.current, bookkeeping);
    fitWhenSelectionCleared(mapSurface, selectedPointId, pointsRef.current, bookkeeping);
  }, [mapSurface, selectedPointId, pointsSignature, pointsRef, bookkeeping]);
}

/* Focus replays exactly once per distinct plotted point — the bookkeeping
 * remembers which point currently holds the focus, so a points-array churn
 * that still resolves to the SAME point never re-focuses redundantly. */
function focusSelectedPoint(mapSurface: MapSurfacePort | undefined, selectedPointId: string | undefined, points: readonly Point[], bookkeeping: { current: MountBookkeeping }): void {
  if (mapSurface === undefined || selectedPointId === undefined || !bookkeeping.current.mounted) return;
  const point = points.find((candidate) => candidate.id === selectedPointId);
  if (point === undefined || bookkeeping.current.focusedPointId === point.id) return;
  mapSurface.focus(focusTargetFor(point));
  bookkeeping.current = { ...bookkeeping.current, focusedPointId: point.id };
}

function canvasNoticeOf(props: PointMapCanvasProps, pointCount: number): "error" | "empty" | "loading" | undefined {
  if (props.error !== undefined) return "error";
  if (pointCount > 0) return undefined;
  return props.loading === true ? "loading" : "empty";
}

/* B4 (Pixel QA r1): the empty map carries NO announcement card — the
 * itinerary pane already owns the "no points yet" explanation, and a second
 * copy floating over the map shell read as a broken duplicate. What remains
 * is the quiet canvas with the same attribution chip a mounted basemap
 * would paint, so the pane reads as an intentional map surface. */
function EmptyMapAttribution() {
  return <p className="absolute bottom-2 right-2 rounded-full bg-surface/80 px-3 py-1 text-caption text-ink-secondary">{MAP_ATTRIBUTION}</p>;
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
  if (notice === "empty") return <EmptyMapAttribution />;
  return <div className="relative z-10 flex w-full items-center justify-center">{canvasNoticeBody(props, notice)}</div>;
}

function MapFailedHint({ props, pointCount }: Readonly<{ props: PointMapCanvasProps; pointCount: number }>) {
  if (props.mapStatus !== "failed" || pointCount === 0) return null;
  return <p role="status" className="absolute bottom-2 left-2 rounded-full bg-surface px-3 py-1 text-caption text-ink-secondary">{props.labels.errorHint}</p>;
}

function canvasRegionClass(hasPoints: boolean): string {
  return cn("relative min-h-48 grow bg-surface-subtle sm:min-h-0", hasPoints ? "" : "flex items-center justify-center");
}

function signatureOf(points: readonly Point[]): string {
  return points.map((point) => `${point.id}@${String(point.longitude)},${String(point.latitude)}#${point.name}/${point.title ?? ""}/${point.bangumi_id}`).join("|");
}

/* The three useLatestRef results are stable ref objects — the wiring record
 * is rebuilt per render but the effect deps below read only the stable refs,
 * so nothing here can ever remount the surface. */
function useMapWiring(props: PointMapCanvasProps, points: readonly Point[], canvasRef: Readonly<{ current: HTMLDivElement | null }>, bookkeeping: { current: MountBookkeeping }): void {
  const genRef = useRef(0);
  const pointsRef = useLatestRef(points);
  const firstSymbolIdRef = useLatestRef(props.firstSymbolId);
  const selectedPointIdRef = useLatestRef(props.selectedPointId);
  useMapMount(canvasRef, props.mapSurface, bookkeeping, genRef, pointsRef, firstSymbolIdRef, selectedPointIdRef);
  useMapSync(props.mapSurface, signatureOf(points), props.firstSymbolId, pointsRef, bookkeeping, selectedPointIdRef);
  useSelectionFocus(props.mapSurface, props.selectedPointId, signatureOf(points), pointsRef, bookkeeping);
}

function SchematicPreview({ points }: Readonly<{ points: readonly Point[] }>) {
  const markers = schematicMarkersOf(points);
  return (
    <div aria-hidden="true" className="absolute inset-2 grid grid-cols-4 grid-rows-4 rounded-xl border border-hairline bg-washi/60">
      {markers.map((marker) => <SchematicMarker key={marker.label} marker={marker} />)}
      {Array.from({ length: 16 }, (_, cell) => <span key={`cell-${String(cell)}`} className="border-[0.5px] border-hairline/50" />)}
    </div>
  );
}

function SchematicMarker({ marker }: Readonly<{ marker: SchematicMarkerView }>) {
  const style = { left: `${String(marker.x * 100)}%`, top: `${String(marker.y * 100)}%` };
  return <span className="absolute flex h-6 min-w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-inari px-1 text-caption font-semibold tabular-nums text-on-inari" style={style}>{marker.label}</span>;
}

/* The schematic preview carries the numbered stop pins + route order on a
 * clean canvas. It stands in whenever there is no map port, the port failed,
 * or the dev-mock build runs its offline ground (no tile server) — never a
 * blank pane when the draft already has stops (V3). */
function schematicOf(props: PointMapCanvasProps, points: readonly Point[]) {
  if (points.length === 0) return null;
  const fallback = props.mapSurface === undefined || __ANIMICHI_DEV_MOCK__ || props.mapStatus === "failed";
  return fallback ? <SchematicPreview points={points} /> : null;
}

function SchematicAttribution() {
  return <p className="absolute bottom-2 right-2 rounded-full bg-surface/80 px-3 py-1 text-caption text-ink-secondary">{MAP_ATTRIBUTION}</p>;
}

function SchematicLayer({ props, points }: Readonly<{ props: PointMapCanvasProps; points: readonly Point[] }>) {
  const schematic = schematicOf(props, points);
  if (schematic === null) return null;
  return <>{schematic}<SchematicAttribution /></>;
}

function CanvasRegion({ props, points, canvasRef }: Readonly<{ props: PointMapCanvasProps; points: readonly Point[]; canvasRef: Readonly<{ current: HTMLDivElement | null }> }>) {
  return (
    <div className={canvasRegionClass(points.length > 0)}>
      <div ref={canvasRef} role="application" aria-label={props.labels.mapLabel} className="absolute inset-0" />
      <SchematicLayer props={props} points={points} />
      <CanvasNotice props={props} pointCount={points.length} />
      <MapFailedHint props={props} pointCount={points.length} />
    </div>
  );
}

function pointListOf(props: PointMapCanvasProps, points: readonly Point[]) {
  if (points.length === 0) return null;
  return <AccessiblePointList points={points} selectedPointId={props.selectedPointId} onSelectPoint={props.onSelectPoint} listLabel={props.labels.listLabel} />;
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
