/**
 * `InlineMapPreview` — lightweight pure-SVG inline compact map card rendered
 * inside the mobile Act 2 vertical scroll (`m-flow-2-chat-draft.html`), NEVER
 * mounting a second MapLibre instance. Tapping it opens the full-screen map
 * sheet carrying the single live `PointMapCanvas`.
 */

import { SchematicCartography } from "../ui/SchematicCartography";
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

function PreviewPin({ marker, active }: Readonly<{ marker: SchematicMarkerView; active: boolean }>) {
  const style = { left: `${String(marker.x * 100)}%`, top: `${String(marker.y * 100)}%` };
  const tone = active ? "bg-inari text-on-inari border-surface" : "bg-surface text-ink border-ink";
  return <span style={style} className={`absolute grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border text-caption font-bold tabular-nums shadow-[var(--map-contact-shadow)] ${tone}`}>{marker.label}</span>;
}

function PreviewButton({ markers, selectedIdx, copy, onOpenMap }: Readonly<{ markers: readonly SchematicMarkerView[]; selectedIdx: number; copy: WorkbenchCopy; onOpenMap: () => void }>) {
  return (
    <button type="button" onClick={onOpenMap} aria-label={`${copy.openMapButton} · ${copy.mapPreviewTapHint}`} className="photo-frame v4-focus-ring relative block h-[112px] w-full shrink-0 overflow-hidden rounded-[12px] border-0 bg-surface-subtle p-0 text-left max-[359px]:h-24 md:hidden">
      <SchematicCartography markers={markers} labelSize={26} />{markers.map((marker, index) => <PreviewPin key={marker.label} marker={marker} active={index === selectedIdx || (selectedIdx === -1 && index === 0)} />)}
      <span className="pointer-events-none absolute bottom-2 right-2 rounded-full bg-surface/95 px-2.5 py-1 text-caption font-semibold text-ink shadow-bar">{copy.openMapButton}</span>
    </button>
  );
}

export function InlineMapPreview({ clusters, selectedPointId, copy, onOpenMap }: InlineMapPreviewProps) {
  const points = distinctClusterPoints(clusters);
  if (points.length === 0) return null;
  return <PreviewButton markers={schematicMarkersOf(points)} selectedIdx={points.findIndex((point) => point.id === selectedPointId)} copy={copy} onOpenMap={onOpenMap} />;
}
