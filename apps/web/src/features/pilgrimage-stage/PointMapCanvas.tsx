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

/** True while the surface is busy — spinner or adapter boot — with nothing to show. */
export function mapCanvasIsLoading(loading: boolean, mapSurface: unknown, mapStatus: MapSurfaceStatus, pointCount: number): boolean {
  if (pointCount > 0) return false;
  if (loading) return true;
  return mapSurface !== undefined && mapStatus === "loading";
}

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

/* The mount effect keys ONLY on the port identity: prop updates (points,
 * selection) never remount the long-lived surface — they flow through the
 * sync/focus effects below. mount() is async; unmount() is dropped when the
 * cleanup runs before the mount resolved. */
function useMapMount(canvasRef: Readonly<{ current: HTMLDivElement | null }>, mapSurface: MapSurfacePort | undefined, bookkeeping: { current: MountBookkeeping }, firstSymbolId: string | undefined, pointsRef: Readonly<{ current: readonly Point[] }>): void {
  useEffect(() => {
    if (mapSurface === undefined || canvasRef.current === null) return undefined;
    return armMapMount(mapSurface, canvasRef.current, bookkeeping, firstSymbolId, pointsRef.current);
  }, [mapSurface, canvasRef, bookkeeping, firstSymbolId, pointsRef]);
}

function resolveMapMount(mapSurface: MapSurfacePort, bookkeeping: { current: MountBookkeeping }, isDisposed: () => boolean, firstSymbolId: string | undefined, points: readonly Point[]): void {
  if (isDisposed()) {
    mapSurface.unmount();
    return;
  }
  bookkeeping.current = { ...bookkeeping.current, mounted: true };
  syncMapPoints(mapSurface, firstSymbolId, points, bookkeeping);
}

function armMapMount(mapSurface: MapSurfacePort, container: HTMLDivElement, bookkeeping: { current: MountBookkeeping }, firstSymbolId: string | undefined, points: readonly Point[]): () => void {
  let disposed = false;
  void mapSurface.mount(container).then(() => { resolveMapMount(mapSurface, bookkeeping, () => disposed, firstSymbolId, points); });
  return () => {
    disposed = true;
    bookkeeping.current = { mounted: false, fitted: false };
    mapSurface.unmount();
  };
}

/* Points sync + the one initial bounds fit: the fit happens exactly once
 * per mount, on the first sync that carries points; an explicit selection
 * focus after that is the visitor's own command and always wins. */
function useMapSync(mapSurface: MapSurfacePort | undefined, pointsSignature: string, firstSymbolId: string | undefined, pointsRef: Readonly<{ current: readonly Point[] }>, bookkeeping: { current: MountBookkeeping }): void {
  useEffect(() => {
    syncMapPoints(mapSurface, firstSymbolId, pointsRef.current, bookkeeping);
  }, [mapSurface, pointsSignature, firstSymbolId, pointsRef, bookkeeping]);
}

function syncMapPoints(mapSurface: MapSurfacePort | undefined, firstSymbolId: string | undefined, points: readonly Point[], bookkeeping: { current: MountBookkeeping }): void {
  if (mapSurface === undefined || !bookkeeping.current.mounted) return;
  mapSurface.syncPoints(points, firstSymbolId);
  if (bookkeeping.current.fitted || points.length === 0) return;
  const bounds = boundsOfPoints(points);
  if (bounds !== undefined) mapSurface.fitBounds(bounds);
  bookkeeping.current = { ...bookkeeping.current, fitted: true };
}

function useSelectionFocus(mapSurface: MapSurfacePort | undefined, selectedPointId: string | undefined, pointsRef: Readonly<{ current: readonly Point[] }>): void {
  useEffect(() => {
    focusSelectedPoint(mapSurface, selectedPointId, pointsRef.current);
  }, [mapSurface, selectedPointId, pointsRef]);
}

function focusSelectedPoint(mapSurface: MapSurfacePort | undefined, selectedPointId: string | undefined, points: readonly Point[]): void {
  if (mapSurface === undefined || selectedPointId === undefined) return;
  const point = points.find((candidate) => candidate.id === selectedPointId);
  if (point !== undefined) mapSurface.focus(focusTargetFor(point));
}

function pointRowClass(selected: boolean): string {
  const state = selected ? "bg-inari-soft" : "bg-transparent";
  return cn("ui-tap v4-focus-ring flex w-full items-center gap-3 px-3 text-left active:bg-surface-subtle disabled:cursor-default", state);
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
      <Badge bangumiHue={bangumiHueOf(point.bangumi_id)}><span lang="ja" className="max-w-32 truncate">{bangumiLabelOf(point)}</span></Badge>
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
  return points.map((point) => `${point.id}@${String(point.longitude)},${String(point.latitude)}`).join("|");
}

function useMapWiring(props: PointMapCanvasProps, points: readonly Point[], canvasRef: Readonly<{ current: HTMLDivElement | null }>, bookkeeping: { current: MountBookkeeping }): void {
  const pointsRef = useLatestRef(points);
  useMapMount(canvasRef, props.mapSurface, bookkeeping, props.firstSymbolId, pointsRef);
  useMapSync(props.mapSurface, signatureOf(points), props.firstSymbolId, pointsRef, bookkeeping);
  useSelectionFocus(props.mapSurface, props.selectedPointId, pointsRef);
}

function CanvasRegion({ props, points, canvasRef }: Readonly<{ props: PointMapCanvasProps; points: readonly Point[]; canvasRef: Readonly<{ current: HTMLDivElement | null }> }>) {
  return (
    <div className={canvasRegionClass(points.length > 0)}>
      <div ref={canvasRef} role="img" aria-label={props.labels.mapLabel} className="absolute inset-0" />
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
