/**
 * `AgentBridgeHost` — the runtime wiring of the `/chat` workbench. It owns
 * the Agent Bridge (`createAgent` from `@ui-sdk/react/agent`), renders the
 * custom `workbenchSessionHandle` primitive that makes the Session
 * agent-addressable, and composes `ChatWorkbench` with the live
 * `ItinerarySession` view. Two disciplines hold here:
 *
 * - **Origin discipline (ADR-0013)**: every Session command carries its
 *   origin envelope `{ details: { source } }` — the bridge reports `agent`
 *   for agent-run steps, and the fail-closed guardrail inside the Session
 *   rejects `save_route` for anything but an explicit user gesture, before
 *   any mutation or persistence. Bridge verbs surface the Session's real
 *   `DispatchResult`: a rejected step throws, so `act` reports `ok: false`
 *   with the reason instead of a silent success.
 * - **Deferred-save discipline**: a guest's save opens `DeferredAuthDrawer`
 *   for the magic-link claim; a signed-in save dispatches directly.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import BridgeModule from "./bridge-module";
import type { CommandOrigin, ItineraryCommand, ItinerarySession, ItinerarySessionView } from "../../features/itinerary-session/contract";
import { useItinerarySession } from "../../features/itinerary-session/use-itinerary-session";
import type { AuthStatusView, ConversationTranscriptEntry, V4RuntimePorts } from "../../platform/ports";
import { ChatWorkbench, type WorkbenchPane } from "./ChatWorkbench";
import { conversationTimeline, liveEntriesOf } from "./conversation-timeline";
import { useRestoredHistory } from "./use-restored-history";
import { HostDrawer } from "./host-drawer";
import { WorkbenchChallenge } from "./WorkbenchChallenge";
import type { GuidanceKey, WorkbenchCopy } from "./workbench-copy";
import type { WorkbenchMessage } from "./ChatTranscript";
import type { WorkbenchAgentBridge } from "./bridge-module";
import { useStageShellChromeRequest } from "../stage-shell/StageShellChrome";
import { hasActiveCanvasOf } from "./workbench-stage";

export type AgentBridgeHostProps = Readonly<{
  copy: WorkbenchCopy;
  session: ItinerarySession;
  ports: V4RuntimePorts;
  magicLink: (email: string) => Promise<void>;
  onBridgeReady?: (bridge: WorkbenchAgentBridge) => void;
  className?: string;
  /* The consumed `?q=` handoff text, when the mount carried one: it is the
   * conversation's first user bubble, so the answer the fox streams back
   * anchors right after the question instead of floating anchorless. */
  initialUserMessage?: string;
  /** Dev-mock field photos keyed by Point id (empty in production). */
  fieldPhotoUrls?: Readonly<Record<string, string>>;
}>;

export type { WorkbenchAgentBridge } from "./bridge-module";
export type { BridgeModuleProps } from "./bridge-module";

interface HostUiState {
  readonly activePane: WorkbenchPane;
  /* Null is the pristine "nothing selected" state; the boundary converts it
   * to the optional prop the workbench surface expects. */
  readonly selectedPointId: string | null;
  readonly drawerOpen: boolean;
}

/* Working guidance is honest only while a turn is actually in flight: a
 * settled turn that happened to end on `planning`/`recognizing` stage (the
 * production fox_stage-only reply) must not leave the strip pulsing
 * "Planning the order of stops…" forever — the posture falls back to the
 * settled draft or the idle invitation. `turnActive` absent means not busy. */
export function guidanceOf(view: ItinerarySessionView, drawerOpen: boolean): GuidanceKey {
  if (view.error !== undefined) return "guidanceError";
  if (drawerOpen) return "guidanceSaving";
  if (view.turnActive !== true) return view.clusters.length > 0 ? "guidanceDraftReady" : "guidanceIdle";
  if (view.stage === "recognizing") return "guidanceRecognizing";
  if (view.stage === "planning") return "guidancePlanning";
  if (view.stage === "curating") return "guidanceCurating";
  return view.clusters.length > 0 ? "guidanceDraftReady" : "guidanceIdle";
}

function userOrigin(): CommandOrigin {
  return { details: { source: "user" } };
}


function handoffBubble(initialUserMessage: string | undefined): WorkbenchMessage[] {
  if (initialUserMessage === undefined || initialUserMessage === "") return [];
  return [{ id: "handoff-q", role: "user" as const, text: initialUserMessage }];
}

function useMessages(initialUserMessage: string | undefined) {
  const [messages, setMessages] = useState<readonly WorkbenchMessage[]>(() => handoffBubble(initialUserMessage));
  const counter = useRef(0);
  const append = (text: string): void => {
    counter.current += 1;
    setMessages((current) => [...current, { id: `turn-${String(counter.current)}`, role: "user", text }]);
  };
  return { messages, append };
}

/* The restored-history prefix never re-anchors: it precedes the live
 * transcript verbatim, so a reload reads the conversation exactly as the
 * visitor left it, and everything the resumed session says next appends. */
function useConversation(userMessages: readonly WorkbenchMessage[], assistantMessages: readonly { readonly id: string; readonly text: string }[] | undefined, restored: readonly ConversationTranscriptEntry[], anchors: Map<string, number>): readonly WorkbenchMessage[] {
  return useMemo(
    () => conversationTimeline(userMessages, assistantMessages ?? [], anchors, restored),
    [userMessages, assistantMessages, restored, anchors],
  );
}

function useSessionView(session: ItinerarySession): ItinerarySessionView {
  const bound = useItinerarySession(session);
  return bound.snapshot();
}

function useAuthStatus(ports: V4RuntimePorts, drawerOpen: boolean): [AuthStatusView, () => void] {
  const [authStatus, setAuthStatus] = useState<AuthStatusView>({ status: "pending" });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    void ports.workbench.readAuthStatus().then((status) => { if (live) setAuthStatus(status); }, () => undefined);
    return () => { live = false; };
  }, [ports, tick, drawerOpen]);
  return [authStatus, () => { setTick((current) => current + 1); }];
}

function useHostState() {
  const [state, setState] = useState<HostUiState>({ activePane: "conversation", selectedPointId: null, drawerOpen: false });
  const patch = (next: Partial<HostUiState>): void => { setState((current) => ({ ...current, ...next })); };
  return { state, patch };
}

function commandIsSave(command: ItineraryCommand): command is Extract<ItineraryCommand, { type: "save_route" }> {
  return command.type === "save_route";
}

function commandVerdict(command: ItineraryCommand, authStatus: AuthStatusView): "dispatch" | "defer" {
  if (!commandIsSave(command)) return "dispatch";
  return authStatus.status === "signed_in" ? "dispatch" : "defer";
}

type PatchHost = (next: Partial<HostUiState>) => void;

/* There is deliberately no client-side "resume the pending save" memory:
 * the magic-link callback is a full cross-origin navigation that remounts
 * `/chat`, so any in-memory pending command would be dead state. Instead
 * the claim of the guest draft is idempotent in the Session itself — the
 * visitor taps Save once after returning and the Session's save pipeline
 * claims-then-saves in one round trip. */
function useHostCommands(session: ItinerarySession, authStatus: AuthStatusView, patch: PatchHost) {
  const onCommand = (command: ItineraryCommand): void => {
    if (commandVerdict(command, authStatus) === "dispatch") session.act(command, userOrigin());
    else patch({ drawerOpen: true });
  };
  return { onCommand };
}

/* Busy means a turn is actively in flight: the composer is disabled exactly
 * while the Session is upstream-bound, and never locked by the replay
 * posture of a fresh stream. `hostBusy` is the single source the composer,
 * the test contract, and the bridge share. */
export function hostBusy(view: ItinerarySessionView): boolean {
  return view.turnActive === true;
}

/* The transcript echoes the visitor turn instantly; the Session verb runs
 * async and every rejection is contained inside it (B5 — nothing floats). */
function sendVisitorMessage(session: ItinerarySession, append: (text: string) => void, text: string): void {
  append(text);
  session.sendMessage(text, userOrigin()).catch(() => undefined);
}

function attachVisitorScreenshots(session: ItinerarySession, files: readonly File[]): void {
  session.recognizeScreenshots(files, userOrigin()).catch(() => undefined);
}

function paneCallbacks(patch: PatchHost, onCommand: (command: ItineraryCommand) => void) {
  return {
    onCommand,
    onPaneChange: (pane: WorkbenchPane) => { patch({ activePane: pane }); },
    onSelectPoint: (pointId: string) => { patch({ selectedPointId: pointId }); },
    onSelectChoice: (choiceId: string) => { onCommand({ type: "answer_clarification", choiceId }); },
    onDismissError: () => { onCommand({ type: "dismiss_error" }); },
  };
}

function turnCallbacks(session: ItinerarySession, append: (text: string) => void) {
  return {
    onSendMessage: (text: string) => { sendVisitorMessage(session, append, text); },
    onAttachScreenshots: (files: readonly File[]) => { attachVisitorScreenshots(session, files); },
    onPlanCandidate: (pointId: string) => { planCandidate(session, pointId); },
  };
}

function workbenchCallbacks(props: AgentBridgeHostProps, patch: PatchHost, onCommand: (command: ItineraryCommand) => void, append: (text: string) => void) {
  return { ...paneCallbacks(patch, onCommand), ...turnCallbacks(props.session, append) };
}

/* Tapping a recognized candidate plans around it — the same verb the URL
 * handoff uses, so the draft lands in the Draft pane as curated clusters. */
function planCandidate(session: ItinerarySession, pointId: string): void {
  session.planPoints([pointId], userOrigin()).catch(() => undefined);
}

/* The specific failure copy: validation errors name their own cause in the
 * visitor's locale; stream errors fall back to the generic error guidance. */
function errorDetailOf(view: ItinerarySessionView, copy: WorkbenchCopy): string | undefined {
  if (view.error === "unsupported_file") return copy.errorUnsupportedFile;
  if (view.error === "file_too_large") return copy.errorFileTooLarge;
  if (view.error === "files_required") return copy.errorFilesRequired;
  return undefined;
}

function workbenchProps(props: AgentBridgeHostProps, view: ItinerarySessionView, messages: readonly WorkbenchMessage[], ui: HostUiState, callbacks: ReturnType<typeof workbenchCallbacks>) {
  return {
    copy: props.copy, view, messages,
    guidance: guidanceOf(view, ui.drawerOpen), activePane: ui.activePane, selectedPointId: ui.selectedPointId ?? undefined,
    errorDetail: errorDetailOf(view, props.copy),
    busy: hostBusy(view), mapSurface: props.ports.mapSurface, fieldPhotoUrls: props.fieldPhotoUrls, className: props.className, ...callbacks,
  };
}

/* The bridge's null value is an honest deselection: no point is selected. */
function selectPoint(patch: PatchHost): (pointId: string | null) => void {
  return (pointId) => { patch({ selectedPointId: pointId }); };
}

/* The settlement-instant reader of the live transcript: the ref is kept
 * current after every commit, so when the history read resolves — deep
 * inside a promise continuation, outside any render — it reads the live
 * entries as they are at THAT instant, which is the seam the one-shot
 * overlap trim strips exactly once. */
function useLiveEntries(messages: readonly WorkbenchMessage[], assistantMessages: readonly { readonly id: string; readonly text: string }[] | undefined, anchors: Map<string, number>): () => readonly { role: string; text: string }[] {
  const live = useRef<readonly { role: string; text: string }[]>([]);
  useEffect(() => { live.current = liveEntriesOf(messages, assistantMessages ?? [], anchors); });
  /* The getter's identity must never change: it reads the ref at call
   * time, so one stable closure serves every render — a fresh closure per
   * render would re-fire the hydration effect in an endless loop. */
  return useCallback(() => live.current, []);
}

function useTranscript(props: AgentBridgeHostProps) {
  const { messages, append } = useMessages(props.initialUserMessage);
  const view = useSessionView(props.session);
  /* One anchor memory serves both readers: the rendered timeline and the
   * hydration seam trim must agree on where every answer sits, or the
   * trim compares against an order the visitor never sees. */
  const anchors = useRef(new Map<string, number>()).current;
  const liveEntries = useLiveEntries(messages, view.assistantMessages, anchors);
  const restored = useRestoredHistory(props.ports.workbench, view.sessionId, props.initialUserMessage !== undefined, liveEntries);
  useRestoredClarification(props.session, restored.pendingClarification);
  useRestoredSearchResults(props.session, restored.restoredSearchResults);
  return { view, append, timeline: useConversation(messages, view.assistantMessages, restored.entries, anchors) };
}

/* The reloaded session re-arms exactly the clarification the server still
 * holds open — never an older one: the snapshot carries only the server's
 * verdict, so absence renders every historical question read-only. */
function useRestoredClarification(session: ItinerarySession, pending: { readonly question: string; readonly clarificationId: number | undefined; readonly choices: readonly { readonly id: string; readonly label: string }[] } | undefined): void {
  useEffect(() => {
    if (pending !== undefined) session.restoreClarification(pending);
  }, [session, pending]);
}

/* The reloaded spots re-arm exactly as the streamed ones did — same block,
 * same click lane — under the session's own staleness guard, so a hydration
 * landing after the visitor already moved never resurrects dead buttons. */
function useRestoredSearchResults(session: ItinerarySession, points: readonly { readonly id: string; readonly name: string }[] | undefined): void {
  useEffect(() => {
    if (points !== undefined) session.restoreSearchResults(points);
  }, [session, points]);
}

function useHostComposition(props: AgentBridgeHostProps) {
  const { state, patch } = useHostState();
  const { view, append, timeline } = useTranscript(props);
  const [authStatus, refreshAuth] = useAuthStatus(props.ports, state.drawerOpen);
  const { onCommand } = useHostCommands(props.session, authStatus, patch);
  const callbacks = workbenchCallbacks(props, patch, onCommand, append);
  return { state, patch, view, messages: timeline, authStatus, refreshAuth, callbacks };
}

function bridgePropsOf(props: AgentBridgeHostProps, host: ReturnType<typeof useHostComposition>) {
  return {
    session: props.session, copy: props.copy, view: host.view,
    onSelectPoint: selectPoint(host.patch), onBridgeReady: props.onBridgeReady,
  };
}

function hostBody(props: AgentBridgeHostProps, host: ReturnType<typeof useHostComposition>) {
  return (
    <>
      <BridgeModule {...bridgePropsOf(props, host)} />
      <WorkbenchChallenge authStatus={host.authStatus} />
      <ChatWorkbench {...workbenchProps(props, host.view, host.messages, host.state, host.callbacks)} />
    </>
  );
}

export function AgentBridgeHost(props: AgentBridgeHostProps) {
  const host = useHostComposition(props);
  /* Act 2 (turns, search results, or draft stops exist): auto-collapse the
   * 232px sidebar to the 52px icon rail (Ryugi Option 1, Act 2), and on the
   * phone retire the bottom capsule — Act 2 owns the whole mobile screen
   * with its own single composer dock (FE-T4 de-slop: the double-nested
   * bottom bar stole ~70px of feed). */
  useStageShellChromeRequest({ railCollapsed: hasActiveCanvasOf(host.view, host.messages), hideMobileCapsule: hasActiveCanvasOf(host.view, host.messages) });
  const drawer = <HostDrawer props={props} authStatus={host.authStatus} drawerOpen={host.state.drawerOpen} patch={host.patch} refreshAuth={host.refreshAuth} />;
  return <>{hostBody(props, host)}{drawer}</>;
}
