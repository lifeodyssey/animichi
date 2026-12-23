/**
 * `InlineMapPreview` — lightweight pure-SVG inline compact map card rendered
 * inside the mobile Act 2 vertical scroll (`m-flow-2-chat-draft.html`), NEVER
 * mounting a second MapLibre instance. Tapping it opens the full-screen map
 * sheet carrying the single live `PointMapCanvas`.
 */

import type { PointClusterView } from "../../features/itinerary-session/contract";
import { distinctClusterPoints, schematicMarkersOf } from "../../features/pilgrimage-stage/lib/clusters";
import type { SchematicMarkerView } from "../../features/pilgrimage-stage/lib/clusters";
import type { WorkbenchCopy } from "./workbench-copy";

export type InlineMapPreviewProps = Readonly<{
  clusters: readonly PointClusterView[];
  selectedPointId?: string;
  copy: WorkbenchCopy;
  onOpenMap: () => void;
}>;

function routePathOf(markers: readonly SchematicMarkerView[]): string {
  if (markers.length < 2) return "";
  return markers.map((marker, index) => `${index === 0 ? "M" : "L"} ${String(Math.round(marker.x * 360))} ${String(Math.round(marker.y * 124))}`).join(" ");
}

function PreviewMapSvg({ markers }: Readonly<{ markers: readonly SchematicMarkerView[] }>) {
  const path = routePathOf(markers);
  return (
    <svg aria-hidden="true" viewBox="0 0 360 124" preserveAspectRatio="none" className="absolute inset-0 size-full">
      <rect width="360" height="124" fill="var(--color-surface-subtle)" /><path d="M 0 88 Q 110 66 210 78 T 360 54" fill="none" stroke="var(--color-info-soft)" strokeWidth="20" />
      <path d="M 32 0 L 116 124 M 238 0 L 298 124 M 0 42 L 360 36" fill="none" stroke="var(--color-surface)" strokeWidth="3.5" />
      {path === "" ? null : <path d={path} fill="none" stroke="var(--color-accent)" strokeWidth="3" strokeDasharray="6 5" strokeLinecap="round" />}
    </svg>
  );
}

function PreviewPin({ marker, active }: Readonly<{ marker: SchematicMarkerView; active: boolean }>) {
  const style = { left: `${String(marker.x * 100)}%`, top: `${String(marker.y * 100)}%` };
  const tone = active ? "bg-inari text-on-inari border-surface" : "bg-surface text-ink border-ink";
  return <span style={style} className={`absolute grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border text-caption font-bold tabular-nums shadow-[var(--map-contact-shadow)] ${tone}`}>{marker.label}</span>;
}

function PreviewButton({ markers, selectedIdx, copy, onOpenMap }: Readonly<{ markers: readonly SchematicMarkerView[]; selectedIdx: number; copy: WorkbenchCopy; onOpenMap: () => void }>) {
  return (
    <button type="button" onClick={onOpenMap} aria-label={`${copy.openMapButton} · ${copy.mapPreviewTapHint}`} className="photo-frame v4-focus-ring relative block h-[112px] w-full shrink-0 rounded-[12px] border-0 bg-surface-subtle p-0 text-left md:hidden">
      <PreviewMapSvg markers={markers} />{markers.map((marker, index) => <PreviewPin key={marker.label} marker={marker} active={index === selectedIdx || (selectedIdx === -1 && index === 0)} />)}
      <span className="pointer-events-none absolute bottom-2 right-2 rounded-full bg-surface/95 px-2.5 py-1 text-caption font-semibold text-ink shadow-bar">{copy.openMapButton}</span>
    </button>
  );
}

export function InlineMapPreview({ clusters, selectedPointId, copy, onOpenMap }: InlineMapPreviewProps) {
  const points = distinctClusterPoints(clusters);
  if (points.length === 0) return null;
  return <PreviewButton markers={schematicMarkersOf(points)} selectedIdx={points.findIndex((point) => point.id === selectedPointId)} copy={copy} onOpenMap={onOpenMap} />;
}
