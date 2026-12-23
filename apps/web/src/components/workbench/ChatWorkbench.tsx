/**
 * `ChatWorkbench` — the Progressive Option 1 AI Workbench rebuilt 1:1 to the
 * approved Ryugi artboards (`d-flow-1-launchpad`, `d-flow-2-canvas`,
 * `d-option1-progressive`, `m-flow-2-chat-draft`).
 *
 * - Act 1 (`!hasActiveCanvas`): quiet centered `max-w-[648px]` Kyoto Washi
 *   launchpad (コンちゃん fox + Kyoto Mincho H1 + concentric rounded composer
 *   + single-axis `0.5px` hairline starter rows). Zero empty draft box, zero
 *   blank map slab!
 * - Act 2 (`hasActiveCanvas`):
 *   - Desktop `>= 1024px`: middle `clamp(400px,38%,472px)` borderless Kyoto
 *     Washi stream + hairline curated stop rows + right `60%` live MapLibre
 *     canvas with floating top HUD and floating pure-white physical postcard;
 *   - Tablet `768–1023px`: full-width borderless stream + floating `"地図を見る"`
 *     pill opening the single live map + postcard in a right slide-over drawer;
 *   - Mobile `320–767px`: single natural Kyoto Washi scroll with lightweight
 *     inline map preview (tapping opens full-screen map sheet) + hairline stops
 *     + concentric dual-state composer sitting cleanly above the `192×46px`
 *     capsule. ZERO stacked `会話 / 下書き / 地図` text tab strip!
 */

import { useState, type ReactNode } from "react";
import type { ItineraryCommand, ItinerarySessionView } from "../../features/itinerary-session/contract";
import { ItineraryDraftList } from "../../features/pilgrimage-stage/ItineraryDraftList";
import { PointMapCanvas } from "../../features/pilgrimage-stage/PointMapCanvas";
import { draftListLabels, mapCanvasLabels } from "../../features/pilgrimage-stage/stories-copy";
import type { MapSurfacePort, MapSurfaceStatus } from "../../platform/ports";
import { cn } from "../../lib/utils";
import { FoxGuidance } from "./FoxGuidance";
import type { GuidanceKey, WorkbenchCopy } from "./workbench-copy";
import { ChatTranscript, type WorkbenchMessage } from "./ChatTranscript";
import { InlineMapPreview } from "./InlineMapPreview";
import { LaunchpadStage } from "./LaunchpadStage";
import { MapOverlayDrawer } from "./MapOverlayDrawer";
import { SpotPostcardOverlay } from "./SpotPostcardOverlay";
import { WorkbenchComposer } from "./WorkbenchComposer";
import { activePostcardPointOf, hasActiveCanvasOf, primaryWorkTitleOf, sceneCountOf, totalTravelOf, useIsDesktopStage } from "./workbench-stage";

export type WorkbenchPane = "conversation" | "draft" | "map";

export type ChatWorkbenchProps = Readonly<{
  copy: WorkbenchCopy;
  view: ItinerarySessionView;
  messages: readonly WorkbenchMessage[];
  guidance: GuidanceKey;
  activePane: WorkbenchPane;
  onPaneChange: (pane: WorkbenchPane, source: unknown) => void;
  selectedPointId?: string;
  busy?: boolean;
  composerDisabled?: boolean;
  errorDetail?: string;
  onDismissError?: () => void;
  onCommand: (command: ItineraryCommand) => void;
  onSendMessage: (text: string) => void;
  onAttachScreenshots: (files: readonly File[]) => void;
  onSelectPoint?: (pointId: string) => void;
  onSelectChoice?: (choiceId: string) => void;
  onPlanCandidate?: (pointId: string) => void;
  mapSurface?: MapSurfacePort;
  mapStatus?: MapSurfaceStatus;
  mapSlot?: ReactNode;
  /** Dev-mock field photos keyed by Point id; production leaves this empty
   * and the postcard renders the single reference still. */
  fieldPhotoUrls?: Readonly<Record<string, string>>;
  className?: string;
}>;

/* Full-bleed live map posture: the accessible point list stays in the DOM for
 * screen readers, keyboard focus and cross-pane selection sync, revealing as a
 * crisp floating panel on keyboard focus without stealing resting map space. */
const MAP_FULL_BLEED = "h-full w-full rounded-none border-0";

function headerMetaText(props: ChatWorkbenchProps): string | null {
  const stopCount = props.view.clusters.length;
  if (stopCount === 0) return null;
  const scenes = sceneCountOf(props.view.clusters);
  const countText = props.copy.draftCountBadge.replace("{count}", String(stopCount));
  return scenes > stopCount ? `${String(scenes)} → ${countText}` : countText;
}

function HeaderMapButton({ copy, visible, onOpenMap }: Readonly<{ copy: WorkbenchCopy; visible: boolean; onOpenMap: () => void }>) {
  if (!visible) return null;
  return (
    <button type="button" onClick={onOpenMap} className="v4-focus-ring inline-flex h-11 shrink-0 items-center rounded-full border-0 bg-transparent px-0.5 lg:hidden">
      <span className="inline-flex h-8 items-center gap-1.5 rounded-full border border-hairline bg-surface px-3 text-caption font-semibold text-ink shadow-bar hover:bg-surface-subtle">
        <span aria-hidden="true">◎</span><span>{copy.openMapButton}</span>
      </span>
    </button>
  );
}

function HeaderRight({ props, meta, onOpenMap }: Readonly<{ props: ChatWorkbenchProps; meta: string | null; onOpenMap: () => void }>) {
  return <div className="flex shrink-0 items-center gap-2">{meta === null ? null : <span className="hidden text-caption tabular-nums text-ink-secondary lg:inline">{meta}</span>}<HeaderMapButton copy={props.copy} visible={props.view.clusters.length > 0} onOpenMap={onOpenMap} /></div>;
}

function ColumnHeader({ props, onOpenMap }: Readonly<{ props: ChatWorkbenchProps; onOpenMap: () => void }>) {
  const title = primaryWorkTitleOf(props.view.clusters, props.copy.saveTitleDefault);
  return (
    <header className="hidden shrink-0 items-center justify-between gap-3 border-b-[length:var(--hairline)] border-separator px-5 py-2.5 md:flex">
      <h1 lang="ja" className="m-0 min-w-0 truncate font-display text-lg font-semibold text-ink">{title}</h1><HeaderRight props={props} meta={headerMetaText(props)} onOpenMap={onOpenMap} />
    </header>
  );
}

function travelLineParts(props: ChatWorkbenchProps): readonly string[] {
  const travel = totalTravelOf(props.view.clusters);
  const labels = draftListLabels(props.copy.locale);
  const parts: string[] = [];
  if (travel.transitMinutes > 0) parts.push(`${labels.transitLabel} ${String(travel.transitMinutes)}${labels.minutesUnit}`);
  if (travel.walkMinutes > 0) parts.push(`${labels.walkLabel} ${String(travel.walkMinutes)}${labels.minutesUnit}`);
  return parts;
}

function TransitSummaryLine({ props }: Readonly<{ props: ChatWorkbenchProps }>) {
  const parts = travelLineParts(props);
  if (parts.length === 0) return null;
  return (
    <div className="flex shrink-0 items-center justify-between border-b-[length:var(--hairline)] border-separator pb-2 text-caption font-semibold tabular-nums text-info">
      <span>{parts.join(" ＋ ")}</span><span>{props.copy.draftCountBadge.replace("{count}", String(props.view.clusters.length))}</span>
    </div>
  );
}

function StreamGuidance({ props }: Readonly<{ props: ChatWorkbenchProps }>) {
  const quiet = props.guidance === "guidanceIdle" || props.guidance === "guidanceDraftReady";
  return <FoxGuidance guidance={props.guidance} copy={props.copy} detail={props.errorDetail} onDismissError={props.onDismissError} className={quiet ? "sr-only" : "px-0 py-1"} />;
}

function draftPropsOf(props: ChatWorkbenchProps, onSelectPoint: (pointId: string) => void) {
  return {
    view: props.view, onCommand: props.onCommand, selectedPointId: props.selectedPointId,
    onSelectPoint, disabled: props.busy === true, compactRows: true, hideFooter: true,
    labels: draftListLabels(props.copy.locale),
  };
}

function StreamDraftBlock({ props, onSelectPoint }: Readonly<{ props: ChatWorkbenchProps; onSelectPoint: (pointId: string) => void }>) {
  if (props.view.clusters.length === 0 && props.view.error === undefined && props.view.stage !== "planning" && props.view.stage !== "curating") return null;
  return <div id="workbench-pane-draft" className="shrink-0"><ItineraryDraftList {...draftPropsOf(props, onSelectPoint)} /></div>;
}

function transcriptPropsOf(props: ChatWorkbenchProps) {
  return {
    copy: props.copy, messages: props.messages, microBlocks: props.view.microBlocks,
    recognizedCandidates: props.view.recognizedCandidates ?? [], recognitionClarification: props.view.recognitionClarification,
    disabled: props.busy === true, onSelectChoice: props.onSelectChoice, onPlanCandidate: props.onPlanCandidate,
  };
}

function MobileRouteSummary({ props }: Readonly<{ props: ChatWorkbenchProps }>) {
  const title = primaryWorkTitleOf(props.view.clusters, props.copy.saveTitleDefault);
  const meta = headerMetaText(props);
  return (
    <div className="flex shrink-0 items-baseline justify-between gap-3 border-b-[length:var(--hairline)] border-separator pb-2 md:hidden">
      <span lang="ja" className="min-w-0 truncate font-display text-[1.0625rem] font-semibold text-ink">{title}</span>
      {meta === null ? null : <span className="shrink-0 text-caption tabular-nums text-ink-secondary">{meta}</span>}
    </div>
  );
}

function StreamFeed({ props, onSelectPoint, onOpenMap }: Readonly<{ props: ChatWorkbenchProps; onSelectPoint: (pointId: string) => void; onOpenMap: () => void }>) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 py-2.5 lg:gap-3 lg:px-5 lg:py-3">
      <MobileRouteSummary props={props} />
      <StreamGuidance props={props} /><ChatTranscript {...transcriptPropsOf(props)} /><TransitSummaryLine props={props} />
      <InlineMapPreview clusters={props.view.clusters} selectedPointId={props.selectedPointId} copy={props.copy} onOpenMap={onOpenMap} />
      <StreamDraftBlock props={props} onSelectPoint={onSelectPoint} />
    </div>
  );
}

function StreamDock({ props }: Readonly<{ props: ChatWorkbenchProps }>) {
  const title = primaryWorkTitleOf(props.view.clusters, props.copy.saveTitleDefault);
  const onSave = () => { props.onCommand({ type: "save_route", title }); };
  return (
    <WorkbenchComposer copy={props.copy} variant="dock" busy={props.busy === true} disabled={props.composerDisabled === true} draftCount={props.view.clusters.length} onSaveDraft={onSave} onSendMessage={props.onSendMessage} onAttachScreenshots={props.onAttachScreenshots} className="shrink-0 border-t-[length:var(--hairline)] border-separator bg-washi px-3 pb-2 pt-1.5" />
  );
}

function StreamColumn({ props, onSelectPoint, onOpenMap }: Readonly<{ props: ChatWorkbenchProps; onSelectPoint: (pointId: string) => void; onOpenMap: () => void }>) {
  return (
    <section id="workbench-pane-conversation" aria-label={props.copy.conversationTab} className="flex h-full min-h-0 w-full flex-col bg-washi lg:w-[clamp(400px,38%,472px)] lg:shrink-0 lg:border-r-[length:var(--hairline)] lg:border-separator">
      <ColumnHeader props={props} onOpenMap={onOpenMap} /><StreamFeed props={props} onSelectPoint={onSelectPoint} onOpenMap={onOpenMap} /><StreamDock props={props} />
    </section>
  );
}

function MapTopHud({ props }: Readonly<{ props: ChatWorkbenchProps }>) {
  const count = sceneCountOf(props.view.clusters);
  if (count === 0) return null;
  const area = primaryWorkTitleOf(props.view.clusters, props.copy.mapDrawerTitle);
  return (
    <div className="pointer-events-none absolute left-4 top-4 z-[var(--z-panel)] inline-flex max-w-[calc(100%-310px)] items-center gap-2 rounded-full bg-surface px-3.5 py-2 text-caption font-semibold text-ink shadow-bar">
      <span lang="ja" className="truncate">{area}</span><span aria-hidden="true" className="text-ink-secondary">·</span><span className="shrink-0 tabular-nums text-ink-secondary">{props.copy.mapHudCount.replace("{count}", String(count))}</span>
    </div>
  );
}

function MapSurfaceBody({ props, postcardOpen, onSelectPoint }: Readonly<{ props: ChatWorkbenchProps; postcardOpen: boolean; onSelectPoint: (pointId: string) => void }>) {
  if (props.mapSlot !== undefined && props.mapSlot !== null) return <div className="relative h-full w-full">{props.mapSlot}</div>;
  return <PointMapCanvas clusters={props.view.clusters} selectedPointId={props.selectedPointId} mapSurface={props.mapSurface} mapStatus={props.mapStatus} postcardOpen={postcardOpen} onSelectPoint={onSelectPoint} visuallyHiddenList labels={mapCanvasLabels(props.copy.locale)} className={MAP_FULL_BLEED} />;
}

function LiveMapStage({ props, postcardOpen, onClosePostcard, onSelectPoint }: Readonly<{ props: ChatWorkbenchProps; postcardOpen: boolean; onClosePostcard: () => void; onSelectPoint: (pointId: string) => void }>) {
  const activePoint = postcardOpen ? activePostcardPointOf(props.view.clusters, props.selectedPointId) : undefined;
  const fieldPhotoUrl = activePoint === undefined ? undefined : props.fieldPhotoUrls?.[activePoint.id];
  return (
    <div id="workbench-pane-map" aria-label={props.copy.mapTab} className="relative h-full min-h-0 w-full flex-1 overflow-hidden bg-surface-subtle">
      <MapSurfaceBody props={props} postcardOpen={postcardOpen} onSelectPoint={onSelectPoint} /><MapTopHud props={props} />
      {activePoint === undefined ? null : <SpotPostcardOverlay point={activePoint} fieldPhotoUrl={fieldPhotoUrl} copy={props.copy} onClose={onClosePostcard} />}
    </div>
  );
}

function MapSheetArm({ props, open, postcardOpen, onClose, onClosePostcard, onSelectPoint }: Readonly<{ props: ChatWorkbenchProps; open: boolean; postcardOpen: boolean; onClose: () => void; onClosePostcard: () => void; onSelectPoint: (pointId: string) => void }>) {
  return (
    <MapOverlayDrawer open={open} copy={props.copy} onClose={onClose}>
      <LiveMapStage props={props} postcardOpen={postcardOpen} onClosePostcard={onClosePostcard} onSelectPoint={onSelectPoint} />
    </MapOverlayDrawer>
  );
}

function useActiveStageState(onSelectPoint?: (pointId: string) => void) {
  const [mapDrawerOpen, setMapDrawerOpen] = useState(false);
  const [postcardDismissed, setPostcardDismissed] = useState(false);
  const selectPoint = (pointId: string) => { setPostcardDismissed(false); onSelectPoint?.(pointId); };
  return { mapDrawerOpen, openMap: () => { setMapDrawerOpen(true); }, closeMap: () => { setMapDrawerOpen(false); }, postcardOpen: !postcardDismissed, closePostcard: () => { setPostcardDismissed(true); }, selectPoint };
}

function ActiveCanvasStage({ props }: Readonly<{ props: ChatWorkbenchProps }>) {
  const isDesktop = useIsDesktopStage();
  const s = useActiveStageState(props.onSelectPoint);
  const mapArm = isDesktop
    ? <LiveMapStage props={props} postcardOpen={s.postcardOpen} onClosePostcard={s.closePostcard} onSelectPoint={s.selectPoint} />
    : <MapSheetArm props={props} open={s.mapDrawerOpen} postcardOpen={s.postcardOpen} onClose={s.closeMap} onClosePostcard={s.closePostcard} onSelectPoint={s.selectPoint} />;
  return <div className="relative flex min-h-0 flex-1 overflow-hidden"><StreamColumn props={props} onSelectPoint={s.selectPoint} onOpenMap={s.openMap} />{mapArm}</div>;
}

export function ChatWorkbench(props: ChatWorkbenchProps) {
  const active = hasActiveCanvasOf(props.view, props.messages);
  return (
    <div data-workbench="" data-workbench-act={active ? "canvas" : "launchpad"} className={cn("tnum flex h-full min-h-full flex-col overflow-hidden bg-washi text-ink", props.className)}>
      {active ? <ActiveCanvasStage props={props} /> : <LaunchpadStage copy={props.copy} guidance={props.guidance} busy={props.busy === true} composerDisabled={props.composerDisabled === true} errorDetail={props.errorDetail} onDismissError={props.onDismissError} onSendMessage={props.onSendMessage} onAttachScreenshots={props.onAttachScreenshots} />}
    </div>
  );
}
