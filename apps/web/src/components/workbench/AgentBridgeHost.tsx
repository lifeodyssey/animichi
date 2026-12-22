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

import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import BridgeModule from "./bridge-module";
import type { CommandOrigin, ItineraryCommand, ItinerarySession, ItinerarySessionView } from "../../features/itinerary-session/contract";
import { useItinerarySession } from "../../features/itinerary-session/use-itinerary-session";
import type { AuthStatusView, ConversationTranscriptEntry, V4RuntimePorts } from "../../platform/ports";
import { ChatWorkbench, type WorkbenchPane } from "./ChatWorkbench";
import { conversationTimeline } from "./conversation-timeline";
import { WorkbenchChallenge } from "./WorkbenchChallenge";
import type { GuidanceKey, WorkbenchCopy } from "./workbench-copy";
import { deferredAuthLabelsFor } from "./workbench-copy";
import type { WorkbenchMessage } from "./ChatTranscript";
import type { WorkbenchAgentBridge } from "./bridge-module";

/* The deferred-auth drawer loads strictly on demand — a guest who never
 * taps Save never pays for it. The agent bridge is NOT split out: it mounts
 * with the workbench on every visit anyway (a lazy boundary here only added
 * a post-mount waterfall for bytes the visitor always downloads), so it
 * ships inside the budgeted `chat-*.js` entry where its cost is measured. */
const LazyDeferredAuthDrawer = lazy(async () => {
  const module = await import("../../features/deferred-auth/DeferredAuthDrawer");
  return { default: module.DeferredAuthDrawer };
});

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
function useConversation(userMessages: readonly WorkbenchMessage[], assistantMessages: readonly { readonly id: string; readonly text: string }[] | undefined, restored: readonly ConversationTranscriptEntry[]): readonly WorkbenchMessage[] {
  const anchors = useRef(new Map<string, number>());
  return useMemo(
    () => conversationTimeline(userMessages, assistantMessages ?? [], anchors.current, restored),
    [userMessages, assistantMessages, restored],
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
    busy: hostBusy(view), mapSurface: props.ports.mapSurface, className: props.className, ...callbacks,
  };
}

/* The draft claim belongs to the DEVICE that built the guest draft, not the
 * conversation session: the edge keys the claim on the device identity. */
function claimAndRefresh(props: AgentBridgeHostProps, refreshAuth: () => void): () => Promise<void> {
  return async () => {
    await props.ports.workbench.claimGuestDraft(props.session.deviceId);
    refreshAuth();
  };
}

function drawerProps(props: AgentBridgeHostProps, authStatus: AuthStatusView, drawerOpen: boolean, patch: PatchHost, refreshAuth: () => void) {
  return {
    open: drawerOpen, routeTitle: props.copy.saveTitleDefault, authStatus, onSendMagicLink: props.magicLink,
    labels: drawerLabelsOf(props.copy),
    onOpenChange: (open: boolean) => { patch({ drawerOpen: open }); },
    onClaimGuestDraft: claimAndRefresh(props, refreshAuth),
  };
}

function drawerLabelsOf(copy: WorkbenchCopy) {
  return deferredAuthLabelsFor(copy.locale);
}

/* The drawer stays mounted once it has opened (its close animation and
 * internal field state belong to one continuous save flow), but it never
 * loads for a visitor who never taps Save. */
function useEverOpened(drawerOpen: boolean): boolean {
  const [everOpened, setEverOpened] = useState(drawerOpen);
  useEffect(() => { if (drawerOpen) setEverOpened(true); }, [drawerOpen]);
  return everOpened;
}

function HostDrawer({ props, authStatus, drawerOpen, patch, refreshAuth }: Readonly<{ props: AgentBridgeHostProps; authStatus: AuthStatusView; drawerOpen: boolean; patch: PatchHost; refreshAuth: () => void }>) {
  const everOpened = useEverOpened(drawerOpen);
  if (!everOpened) return null;
  return (
    <Suspense fallback={null}>
      <LazyDeferredAuthDrawer {...drawerProps(props, authStatus, drawerOpen, patch, refreshAuth)} />
    </Suspense>
  );
}

/* The bridge's null value is an honest deselection: no point is selected. */
function selectPoint(patch: PatchHost): (pointId: string | null) => void {
  return (pointId) => { patch({ selectedPointId: pointId }); };
}

/* The reload hydration: the native conversation persists server-side, so a
 * resumed session's transcript is read once on mount and never re-read —
 * it is the past, immutable. Reading it fires zero chat POSTs, and the
 * handoff-entry case skips it because that mount's conversation starts
 * with the handoff question, not with history. */
function restoreHistory(workbench: V4RuntimePorts["workbench"], sessionId: string, live: () => boolean, setRestored: (entries: readonly ConversationTranscriptEntry[]) => void): void {
  const read = workbench.readConversationHistory?.bind(workbench);
  if (read === undefined) return;
  void read(sessionId).then((snapshot) => {
    if (live() && snapshot.messages.length > 0) setRestored(snapshot.messages);
  }, () => undefined);
}

function useRestoredHistory(props: AgentBridgeHostProps, sessionId: string): readonly ConversationTranscriptEntry[] {
  const [restored, setRestored] = useState<readonly ConversationTranscriptEntry[]>([]);
  const workbench = props.ports.workbench;
  const skip = props.initialUserMessage !== undefined;
  useEffect(() => restoreEffect(workbench, sessionId, skip, setRestored), [workbench, sessionId, skip]);
  return restored;
}

/* The hydration effect's body, factored out of the hook: the cleanup flag
 * is what keeps a torn-down mount from writing state after unmount. */
function restoreEffect(workbench: V4RuntimePorts["workbench"], sessionId: string, skip: boolean, setRestored: (entries: readonly ConversationTranscriptEntry[]) => void): () => void {
  let live = true;
  if (!skip) restoreHistory(workbench, sessionId, () => live, setRestored);
  return () => { live = false; };
}

function useTranscript(props: AgentBridgeHostProps) {
  const { messages, append } = useMessages(props.initialUserMessage);
  const view = useSessionView(props.session);
  const restored = useRestoredHistory(props, view.sessionId);
  return { view, append, timeline: useConversation(messages, view.assistantMessages, restored) };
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
  const drawer = <HostDrawer props={props} authStatus={host.authStatus} drawerOpen={host.state.drawerOpen} patch={host.patch} refreshAuth={host.refreshAuth} />;
  return <>{hostBody(props, host)}{drawer}</>;
}
