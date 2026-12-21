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
import { Badge } from "../../components/ui/Badge";
import { StateNotice } from "../../components/ui/StateNotice";
import { cn } from "../../lib/utils";
import type { MapSurfacePort, MapSurfaceStatus } from "../../platform/ports";
import type { Point } from "@animichi/contract";
import type { PointClusterView } from "../itinerary-session/contract";
import {
  bangumiHueOf,
  bangumiLabelOf,
  boundsOfPoints,
  distinctClusterPoints,
  focusTargetFor,
  schematicPositionsOf,
} from "./lib/clusters";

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

/** One mount's bookkeeping: the surface resolved its mount, the bounds fit ran. */
interface MountBookkeeping {
  mounted: boolean;
  fitted: boolean;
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
    bookkeeping.current = { mounted: false, fitted: false };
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

function syncMapPoints(mapSurface: MapSurfacePort | undefined, firstSymbolId: string | undefined, points: readonly Point[], bookkeeping: { current: MountBookkeeping }, selectedPointId: string | undefined): void {
  if (mapSurface === undefined || !bookkeeping.current.mounted) return;
  mapSurface.syncPoints(points, firstSymbolId);
  if (bookkeeping.current.fitted || points.length === 0 || selectedPointId !== undefined) return;
  const bounds = boundsOfPoints(points);
  if (bounds !== undefined) mapSurface.fitBounds(bounds);
  bookkeeping.current = { ...bookkeeping.current, fitted: true };
}

function useSelectionFocus(mapSurface: MapSurfacePort | undefined, selectedPointId: string | undefined, pointsRef: Readonly<{ current: readonly Point[] }>, bookkeeping: { current: MountBookkeeping }): void {
  useEffect(() => {
    focusSelectedPoint(mapSurface, selectedPointId, pointsRef.current, bookkeeping);
  }, [mapSurface, selectedPointId, pointsRef, bookkeeping]);
}

function focusSelectedPoint(mapSurface: MapSurfacePort | undefined, selectedPointId: string | undefined, points: readonly Point[], bookkeeping: { current: MountBookkeeping }): void {
  if (mapSurface === undefined || selectedPointId === undefined || !bookkeeping.current.mounted) return;
  const point = points.find((candidate) => candidate.id === selectedPointId);
  if (point !== undefined) mapSurface.focus(focusTargetFor(point));
}

function pointRowClass(selected: boolean): string {
  const state = selected ? "bg-inari-soft" : "bg-transparent";
  return cn("ui-tap v4-focus-ring flex w-full flex-wrap items-center gap-3 px-3 text-left active:bg-surface-subtle disabled:cursor-default", state);
}

function cityLineOf(point: Point) {
  if (point.city === undefined) return null;
  return <span lang="ja" className="block truncate text-caption text-ink-secondary">{point.city}</span>;
}

function PointRowText({ point }: Readonly<{ point: Point }>) {
  return (
    <span className="min-w-0 flex-1">
      <span lang="ja" className="block truncate text-body font-medium text-ink">{point.name}</span>
      {cityLineOf(point)}
      <span className="sr-only">{point.title ?? point.name}</span>
    </span>
  );
}

function pressPoint(onSelect: ((pointId: string) => void) | undefined, pointId: string): () => void {
  return () => {
    if (onSelect !== undefined) onSelect(pointId);
  };
}

function PointRowButton({ point, index, selected, onSelect }: Readonly<{ point: Point; index: number; selected: boolean; onSelect: ((pointId: string) => void) | undefined }>) {
  return (
    <button type="button" aria-current={selected ? "location" : undefined} aria-pressed={selected} disabled={onSelect === undefined} onClick={pressPoint(onSelect, point.id)} className={pointRowClass(selected)}>
      <span className="w-6 shrink-0 text-center text-caption font-semibold tabular-nums text-ink-secondary">{index + 1}</span>
      <PointRowText point={point} />
      <Badge bangumiHue={bangumiHueOf(point.bangumi_id)}><span lang="ja">{bangumiLabelOf(point)}</span></Badge>
    </button>
  );
}

function PointRow(props: Readonly<{ point: Point; index: number; selected: boolean; onSelect: ((pointId: string) => void) | undefined }>) {
  return (
    <li>
      <PointRowButton {...props} />
    </li>
  );
}

function AccessiblePointList({ points, selectedPointId, onSelectPoint, listLabel }: Readonly<{ points: readonly Point[]; selectedPointId: string | undefined; onSelectPoint: ((pointId: string) => void) | undefined; listLabel: string }>) {
  const rows = points.map((point, index) => (
    <PointRow key={point.id} point={point} index={index} selected={point.id === selectedPointId} onSelect={onSelectPoint} />
  ));
  return (
    <nav aria-label={listLabel} className="min-h-0 overflow-y-auto border-t border-separator bg-surface sm:border-l sm:border-t-0">
      <ul className="divide-y divide-separator">{rows}</ul>
    </nav>
  );
}

function canvasNoticeOf(props: PointMapCanvasProps, pointCount: number): "error" | "empty" | "loading" | undefined {
  if (props.error !== undefined) return "error";
  if (pointCount > 0) return undefined;
  return props.loading === true ? "loading" : "empty";
}

function canvasNoticeBody(props: PointMapCanvasProps, notice: string) {
  const { labels, onRetry } = props;
  if (notice === "error") return <StateNotice state="error" title={labels.errorTitle} hint={labels.errorHint} retryLabel={labels.retryLabel} onRetry={onRetry} className="m-4" />;
  if (notice === "empty") return <StateNotice state="empty" title={labels.emptyTitle} hint={labels.emptyHint} className="m-4" />;
  return <StateNotice state="loading" label={labels.loadingLabel} rows={2} className="m-4" />;
}

function CanvasNotice({ props, pointCount }: Readonly<{ props: PointMapCanvasProps; pointCount: number }>) {
  const notice = canvasNoticeOf(props, pointCount);
  return notice === undefined ? null : canvasNoticeBody(props, notice);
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
  useSelectionFocus(props.mapSurface, props.selectedPointId, pointsRef, bookkeeping);
}

function SchematicPreview({ points }: Readonly<{ points: readonly Point[] }>) {
  const positions = schematicPositionsOf(points);
  return (
    <div aria-hidden="true" className="absolute inset-2 grid grid-cols-4 grid-rows-4 rounded-xl border border-hairline bg-washi/60">
      {positions.map((position, index) => <SchematicMarker key={points[index]?.id ?? index} position={position} index={index} />)}
      {Array.from({ length: 16 }, (_, cell) => <span key={`cell-${String(cell)}`} className="border-[0.5px] border-hairline/50" />)}
    </div>
  );
}

function SchematicMarker({ position, index }: Readonly<{ position: readonly [number, number]; index: number }>) {
  const style = { left: `${String(position[0] * 100)}%`, top: `${String(position[1] * 100)}%` };
  return <span className="absolute flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-inari text-caption font-semibold tabular-nums text-on-inari" style={style}>{index + 1}</span>;
}

function schematicOf(props: PointMapCanvasProps, points: readonly Point[]) {
  if (props.mapSurface !== undefined || points.length === 0) return null;
  return <SchematicPreview points={points} />;
}

function CanvasRegion({ props, points, canvasRef }: Readonly<{ props: PointMapCanvasProps; points: readonly Point[]; canvasRef: Readonly<{ current: HTMLDivElement | null }> }>) {
  return (
    <div className={canvasRegionClass(points.length > 0)}>
      <div ref={canvasRef} role="img" aria-label={props.labels.mapLabel} className="absolute inset-0" />
      {schematicOf(props, points)}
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
  const bookkeeping = useRef<MountBookkeeping>({ mounted: false, fitted: false });
  const points = distinctClusterPoints(props.clusters);
  useMapWiring(props, points, canvasRef, bookkeeping);
  const shellClass = cn("min-w-0 flex flex-col overflow-hidden rounded-2xl border border-hairline bg-surface sm:flex-row", props.className);
  return (
    <section className={shellClass}>{pointMapCanvasBody(props, points, canvasRef)}</section>
  );
}
