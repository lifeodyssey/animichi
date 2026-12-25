/**
 * `InlineMapPreview` — lightweight pure-SVG inline compact map card rendered
 * inside the mobile Act 2 vertical scroll (`m-flow-2-chat-draft.html`), NEVER
 * mounting a second MapLibre instance. Tapping it opens the full-screen map
 * sheet carrying the single live `PointMapCanvas`. The numbered pins live
 * INSIDE the cartography SVG so they can never drift off the route line or
 * collide, whatever aspect the strip renders at.
 */

import { SchematicCartography } from "../ui/SchematicCartography";
import type { PointClusterView } from "../../features/itinerary-session/contract";
import { activeMarkerIndexOf, distinctClusterPoints, schematicMarkersOf } from "../../features/pilgrimage-stage/lib/clusters";
import type { SchematicInset, SchematicMarkerView } from "../../features/pilgrimage-stage/lib/clusters";
import type { WorkbenchCopy } from "./workbench-copy";

export type InlineMapPreviewProps = Readonly<{
  clusters: readonly PointClusterView[];
  selectedPointId?: string;
  copy: WorkbenchCopy;
  onOpenMap: () => void;
}>;

/* The generous bottom inset keeps the pins clear of the floating open-map
 * chip; vertical margin matters more than the sides because the strip is
 * short. */
const PREVIEW_INSET: SchematicInset = { top: 0.14, bottom: 0.24, left: 0.1, right: 0.1 };

function PreviewButton({ markers, activeIdx, copy, onOpenMap }: Readonly<{ markers: readonly SchematicMarkerView[]; activeIdx: number; copy: WorkbenchCopy; onOpenMap: () => void }>) {
  return (
    <button type="button" onClick={onOpenMap} aria-label={`${copy.openMapButton} · ${copy.mapPreviewTapHint}`} className="photo-frame v4-focus-ring relative block h-[148px] w-full shrink-0 overflow-hidden rounded-[12px] border-0 bg-surface-subtle p-0 text-left max-[359px]:h-28 md:hidden">
      <SchematicCartography markers={markers} activeIndex={activeIdx} />
      <span className="pointer-events-none absolute bottom-2 right-2 rounded-full bg-surface/95 px-2.5 py-1 text-caption font-semibold text-ink shadow-bar">{copy.openMapButton}</span>
    </button>
  );
}

export function InlineMapPreview({ clusters, selectedPointId, copy, onOpenMap }: InlineMapPreviewProps) {
  const points = distinctClusterPoints(clusters);
  if (points.length === 0) return null;
  const markers = schematicMarkersOf(points, PREVIEW_INSET);
  return <PreviewButton markers={markers} activeIdx={activeMarkerIndexOf(markers, points, selectedPointId)} copy={copy} onOpenMap={onOpenMap} />;
}
