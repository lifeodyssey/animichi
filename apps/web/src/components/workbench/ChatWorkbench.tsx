/**
 * `ChatWorkbench` — the `/chat` progressive 3-pane workbench. Pure props:
 * conversation, curated draft and the persistent map render side by side on
 * desktop (`>= lg`) as one progressive surface, and collapse behind a
 * ui-sdk tab switcher on narrower screens. Every verb leaves through
 * callbacks — no network, no storage, no routing. Flat Kyoto-washi: the
 * panes are separated by hairlines and quiet space, never nested card
 * boxes.
 *
 * The map slot defaults to `PointMapCanvas` fed from the session view, but
 * `_stage.tsx` may hoist a single persistent canvas and pass it as
 * `mapSlot` so navigation never remounts the MapLibre surface.
 */

import type { ReactNode } from "react";
import { Tabs, TabsList, TabsTab } from "@ui-sdk/react/tabs";
import type { ItineraryCommand, ItinerarySessionView } from "../../features/itinerary-session/contract";
import { ItineraryDraftList } from "../../features/pilgrimage-stage/ItineraryDraftList";
import { PointMapCanvas } from "../../features/pilgrimage-stage/PointMapCanvas";
import { draftListLabels, mapCanvasLabels } from "../../features/pilgrimage-stage/stories-copy";
import type { MapSurfacePort, MapSurfaceStatus } from "../../platform/ports";
import { cn } from "../../lib/utils";
import { FoxGuidance } from "./FoxGuidance";
import type { GuidanceKey, WorkbenchCopy } from "./workbench-copy";
import { ChatTranscript, type WorkbenchMessage } from "./ChatTranscript";
import { WorkbenchComposer } from "./WorkbenchComposer";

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
  /* Disables the composer WITHOUT the busy hint: `busy` is a live-turn state
   * that announces the fox is thinking, so the inert prelude — where no turn
   * exists and none is coming — needs its own honest non-interactive state. */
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
  className?: string;
}>;

const PANE_IDS: Record<WorkbenchPane, string> = {
  conversation: "workbench-pane-conversation",
  draft: "workbench-pane-draft",
  map: "workbench-pane-map",
};

const WORKBENCH_PANES: readonly WorkbenchPane[] = ["conversation", "draft", "map"];

function paneTabLabel(copy: WorkbenchCopy, pane: WorkbenchPane): string {
  if (pane === "conversation") return copy.conversationTab;
  if (pane === "draft") return copy.draftTab;
  return copy.mapTab;
}

function transcriptPropsOf(props: ChatWorkbenchProps, busy: boolean) {
  return {
    copy: props.copy, messages: props.messages, microBlocks: props.view.microBlocks,
    recognizedCandidates: props.view.recognizedCandidates ?? [], recognitionClarification: props.view.recognitionClarification,
    disabled: busy, onSelectChoice: props.onSelectChoice, onPlanCandidate: props.onPlanCandidate, className: "min-h-0 flex-1",
  };
}

function ConversationBody({ props }: Readonly<{ props: ChatWorkbenchProps }>) {
  const { copy, busy = false } = props;
  return (
    <>
      <FoxGuidance guidance={props.guidance} copy={copy} detail={props.errorDetail} onDismissError={props.onDismissError} className="border-b border-separator" />
      <ChatTranscript {...transcriptPropsOf(props, busy)} />
      <WorkbenchComposer copy={copy} busy={busy} disabled={props.composerDisabled === true} onSendMessage={props.onSendMessage} onAttachScreenshots={props.onAttachScreenshots} className="shrink-0 border-t border-separator px-4 py-3" />
    </>
  );
}

function draftListProps(props: ChatWorkbenchProps) {
  return {
    view: props.view, onCommand: props.onCommand, selectedPointId: props.selectedPointId,
    onSelectPoint: props.onSelectPoint, disabled: props.busy === true, labels: draftListLabels(props.copy.locale),
  };
}

function DraftBody({ props }: Readonly<{ props: ChatWorkbenchProps }>) {
  return <ItineraryDraftList {...draftListProps(props)} className="min-h-0 grow rounded-none border-0" />;
}

function mapCanvasProps(props: ChatWorkbenchProps) {
  return {
    clusters: props.view.clusters, selectedPointId: props.selectedPointId, mapSurface: props.mapSurface,
    mapStatus: props.mapStatus, onSelectPoint: props.onSelectPoint, labels: mapCanvasLabels(props.copy.locale),
  };
}

/* The map pane breathes: `p-4` keeps the canvas off the viewport edge, and
 * the canvas fills the remaining column. The canvas itself is a vertical
 * stack in the workbench — the map above the accessible list — which the
 * arbitrary variants assert without touching the closed Tier-1 surface; a
 * collapsed map strip would crush the map canvas, so the region
 * keeps its 192px floor in the stacked posture. */
const MAP_STACK_CLASSES = "min-h-0 flex-1 sm:flex-col [&>nav]:sm:border-l-0 [&>nav]:sm:border-t [&>nav]:max-h-56";

function MapBody({ props }: Readonly<{ props: ChatWorkbenchProps }>) {
  if (props.mapSlot !== undefined && props.mapSlot !== null) return <div className="relative min-h-0 flex-1 p-4">{props.mapSlot}</div>;
  return <div className="flex min-h-0 flex-1 flex-col p-4"><PointMapCanvas {...mapCanvasProps(props)} className={MAP_STACK_CLASSES} /></div>;
}

function paneBody(props: ChatWorkbenchProps, pane: WorkbenchPane) {
  if (pane === "conversation") return <ConversationBody props={props} />;
  if (pane === "draft") return <DraftBody props={props} />;
  return <MapBody props={props} />;
}

function paneSwitcherTab(copy: WorkbenchCopy, pane: WorkbenchPane) {
  return (
    <TabsTab key={pane} value={pane} id={`workbench-tab-${pane}`} aria-controls={PANE_IDS[pane]} className="ui-tap v4-focus-ring flex-1 px-4 py-2 text-body text-ink data-selected:border-b-2 data-selected:border-inari data-selected:font-medium">
      {paneTabLabel(copy, pane)}
    </TabsTab>
  );
}

function forwardPane(props: ChatWorkbenchProps, value: string | null, details: unknown): void {
  if (value !== null) props.onPaneChange(value as WorkbenchPane, details);
}

function SwitcherTabs({ copy, value, onValueChange }: Readonly<{ copy: WorkbenchCopy; value: string; onValueChange: (value: string | null, details: unknown) => void }>) {
  return (
    <Tabs value={value as WorkbenchPane} onValueChange={onValueChange} className="lg:hidden">
      <TabsList aria-label={copy.paneSwitcherLabel} className="flex border-b border-separator">
        {WORKBENCH_PANES.map((pane) => paneSwitcherTab(copy, pane))}
      </TabsList>
    </Tabs>
  );
}

function PaneSwitcher({ props }: Readonly<{ props: ChatWorkbenchProps }>) {
  const onValueChange = (value: string | null, details: unknown) => { forwardPane(props, value, details); };
  return <SwitcherTabs copy={props.copy} value={props.activePane} onValueChange={onValueChange} />;
}

/* Pane grounds follow the v4 surface hierarchy: the conversation is the
 * card surface, the draft and map float on the recessed subtle — in dark
 * appearance the floor alone reads pitch-black, which the warm sumi
 * surfaces correct. */
function paneGroundClass(pane: WorkbenchPane): string {
  if (pane === "conversation") return "bg-surface";
  return "bg-surface-subtle";
}

function paneDesktopClass(pane: WorkbenchPane): string {
  if (pane === "conversation") return "";
  return "lg:border-l lg:border-separator";
}

/* One pane set serves both layouts: on desktop the three sections sit in a
 * grid row (responsive display variants only — never mixed with base display
 * utilities, because the toolchain emits variant rules before base utilities
 * and the base utility would always win); below lg the tab switcher picks
 * one pane and the others drop out of the render tree through the hidden
 * arm. There is exactly one composer, one transcript and one map canvas in
 * the document, so ids, landmarks and keyboard focus never duplicate. */
/* The mobile container is a flex column, so the visible pane must claim the
 * free column space (`flex-1`): without it the pane heights collapse to
 * their content and the composer floats mid-viewport above a dead void.
 * In the desktop grid `flex` is inert — grid items are not flex items. */
function paneVisibility(props: ChatWorkbenchProps, pane: WorkbenchPane): string {
  const mobile = props.activePane === pane ? "max-lg:flex max-lg:flex-col" : "max-lg:hidden";
  return cn(mobile, "flex-1 lg:flex lg:flex-col", paneDesktopClass(pane), paneGroundClass(pane));
}

/* Each pane is the tabpanel of its switcher tab: `aria-labelledby` names it
 * after the tab — per the ARIA naming rules it wins over any aria-label, so
 * a redundant label would be dead markup. */
function PaneRegion({ pane, props }: Readonly<{ pane: WorkbenchPane; props: ChatWorkbenchProps }>) {
  return (
    <section id={PANE_IDS[pane]} role="tabpanel" aria-labelledby={`workbench-tab-${pane}`} className={cn("min-h-0 min-w-0 overflow-hidden", paneVisibility(props, pane))}>
      {paneBody(props, pane)}
    </section>
  );
}

function WorkbenchPanes({ props }: Readonly<{ props: ChatWorkbenchProps }>) {
  /* The conversation column carries a 308px floor at lg — at a bare 1024px
   * laptop the even fraction split measured 256px for the conversation and
   * Pixel QA red-lit the column as unreadably narrow. The floor breaks the
   * tie in the conversation's favor while the lg fold lasts; at xl the pane
   * family returns to the authored 2/3/3 proportion. */
  const grid = "max-lg:flex max-lg:flex-col lg:grid min-h-0 grow lg:grid-cols-[minmax(308px,1.15fr)_minmax(0,1fr)_minmax(0,1.15fr)] xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_minmax(0,3fr)]";
  return <div className={grid}>{WORKBENCH_PANES.map((pane) => <PaneRegion key={pane} pane={pane} props={props} />)}</div>;
}

export function ChatWorkbench(props: ChatWorkbenchProps) {
  return (
    /* `h-full`, not `100dvh`: inside `_stage` the shell's `<main>` is the
     * scrollport and owns the viewport arithmetic — a viewport-height surface
     * nested in it would overflow by the top rail's height on every screen. */
    <div data-workbench="" className={cn("flex h-full min-h-full flex-col overflow-hidden bg-washi text-ink", props.className)}>
      <PaneSwitcher props={props} />
      <WorkbenchPanes props={props} />
    </div>
  );
}
