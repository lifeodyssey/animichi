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
  saving?: boolean;
  busy?: boolean;
  onCommand: (command: ItineraryCommand) => void;
  onSendMessage: (text: string) => void;
  onAttachScreenshots: (files: readonly File[]) => void;
  onSelectPoint?: (pointId: string) => void;
  onSelectChoice?: (choiceId: string) => void;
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

function paneAriaLabel(copy: WorkbenchCopy, pane: WorkbenchPane): string {
  if (pane === "conversation") return copy.conversationPaneLabel;
  if (pane === "draft") return copy.draftPaneLabel;
  return copy.mapPaneLabel;
}

function ConversationBody({ props }: Readonly<{ props: ChatWorkbenchProps }>) {
  const { copy, view, messages, busy = false } = props;
  return (
    <>
      <FoxGuidance guidance={props.guidance} copy={copy} className="border-b border-separator" />
      <ChatTranscript copy={copy} messages={messages} microBlocks={view.microBlocks} disabled={busy} onSelectChoice={props.onSelectChoice} className="grow" />
      <WorkbenchComposer copy={copy} busy={busy} onSendMessage={props.onSendMessage} onAttachScreenshots={props.onAttachScreenshots} className="border-t border-separator px-4 py-3" />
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

function MapBody({ props }: Readonly<{ props: ChatWorkbenchProps }>) {
  if (props.mapSlot !== undefined && props.mapSlot !== null) return <div className="relative min-h-0 grow">{props.mapSlot}</div>;
  return <PointMapCanvas {...mapCanvasProps(props)} className="min-h-0 grow rounded-none border-0" />;
}

function paneBody(props: ChatWorkbenchProps, pane: WorkbenchPane) {
  if (pane === "conversation") return <ConversationBody props={props} />;
  if (pane === "draft") return <DraftBody props={props} />;
  return <MapBody props={props} />;
}

function paneSwitcherTab(copy: WorkbenchCopy, pane: WorkbenchPane) {
  return (
    <TabsTab key={pane} value={pane} className="ui-tap v4-focus-ring flex-1 px-4 py-2 text-body text-ink data-selected:border-b-2 data-selected:border-inari data-selected:font-medium">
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
function paneVisibility(props: ChatWorkbenchProps, pane: WorkbenchPane): string {
  const mobile = props.activePane === pane ? "max-lg:flex max-lg:flex-col" : "max-lg:hidden";
  return cn(mobile, "lg:flex lg:flex-col", paneDesktopClass(pane));
}

function PaneRegion({ pane, props }: Readonly<{ pane: WorkbenchPane; props: ChatWorkbenchProps }>) {
  return (
    <section id={PANE_IDS[pane]} aria-label={paneAriaLabel(props.copy, pane)} className={cn("min-h-0 min-w-0 overflow-hidden", paneVisibility(props, pane))}>
      {paneBody(props, pane)}
    </section>
  );
}

function WorkbenchPanes({ props }: Readonly<{ props: ChatWorkbenchProps }>) {
  const grid = "max-lg:flex max-lg:flex-col lg:grid min-h-0 grow lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_minmax(0,3fr)]";
  return <div className={grid}>{WORKBENCH_PANES.map((pane) => <PaneRegion key={pane} pane={pane} props={props} />)}</div>;
}

export function ChatWorkbench(props: ChatWorkbenchProps) {
  return (
    <div data-workbench="" className={cn("flex h-full min-h-0 flex-col overflow-hidden bg-washi", props.className)}>
      <PaneSwitcher props={props} />
      <WorkbenchPanes props={props} />
    </div>
  );
}
