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

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createAgent } from "@ui-sdk/react/agent";
import { usePart, usePrimitive } from "@ui-sdk/react/primitive";
import type { CommandOrigin, ItineraryCommand, ItinerarySession, ItinerarySessionView } from "../../features/itinerary-session/contract";
import { useItinerarySession } from "../../features/itinerary-session/use-itinerary-session";
import { DeferredAuthDrawer } from "../../features/deferred-auth/DeferredAuthDrawer";
import type { AuthStatusView, V4RuntimePorts } from "../../platform/ports";
import { ChatWorkbench, type WorkbenchPane } from "./ChatWorkbench";
import type { GuidanceKey, WorkbenchCopy } from "./workbench-copy";
import { deferredAuthLabelsFor } from "./workbench-copy";
import type { WorkbenchMessage } from "./ChatTranscript";
import { workbenchSessionHandle } from "./agent-surface";

export type AgentBridgeHostProps = Readonly<{
  copy: WorkbenchCopy;
  session: ItinerarySession;
  ports: V4RuntimePorts;
  magicLink: (email: string) => Promise<void>;
  onBridgeReady?: (bridge: WorkbenchAgentBridge) => void;
  className?: string;
}>;

export type WorkbenchAgentBridge = ReturnType<typeof createAgent>;

interface HostUiState {
  readonly activePane: WorkbenchPane;
  readonly selectedPointId: string | undefined;
  readonly drawerOpen: boolean;
}

export function guidanceOf(view: ItinerarySessionView, drawerOpen: boolean): GuidanceKey {
  if (view.error !== undefined) return "guidanceError";
  if (drawerOpen) return "guidanceSaving";
  if (view.stage === "recognizing") return "guidanceRecognizing";
  if (view.stage === "planning") return "guidancePlanning";
  if (view.stage === "curating") return "guidanceCurating";
  return view.clusters.length > 0 ? "guidanceDraftReady" : "guidanceIdle";
}

function userOrigin(): CommandOrigin {
  return { details: { source: "user" } };
}

/* Every command crossing the bridge channel is agent-origin by construction:
 * visitor commands never pass through `onCommandChange` — they enter through
 * the workbench callbacks with an explicit user origin instead. */
function agentOrigin(): CommandOrigin {
  return { details: { source: "agent" } };
}

function useMessages() {
  const [messages, setMessages] = useState<readonly WorkbenchMessage[]>([]);
  const counter = useRef(0);
  const append = (text: string): void => {
    counter.current += 1;
    setMessages((current) => [...current, { id: `turn-${String(counter.current)}`, role: "user", text }]);
  };
  return { messages, append };
}

function agentPointsOf(view: ItinerarySessionView) {
  return view.clusters.map((cluster) => ({ id: cluster.anchorPoint.id, name: cluster.anchorPoint.name }));
}

type BridgeHandleProps = Readonly<{ session: ItinerarySession; copy: WorkbenchCopy; onSelectPoint: (pointId: string | null) => void; view: ItinerarySessionView }>;

function bridgeOptions(session: ItinerarySession, view: ItinerarySessionView, onSelectPoint: (pointId: string | null) => void) {
  return {
    dispatchCommand: (command: ItineraryCommand) => session.act(command, agentOrigin()),
    sendMessage: (text: string) => session.sendMessage(text, agentOrigin()),
    runQuery: session.query.bind(session),
    onValueChange: (pointId: string | null) => { onSelectPoint(pointId); },
    points: agentPointsOf(view),
    stage: view.stage,
  };
}

function BridgeHandle({ session, copy, onSelectPoint, view }: BridgeHandleProps) {
  const handle = usePrimitive(workbenchSessionHandle, bridgeOptions(session, view, onSelectPoint));
  return usePart(handle, "root", {}, { "aria-label": copy.bridgeLabel, className: "sr-only" }, "div") as ReactNode;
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
  const [state, setState] = useState<HostUiState>({ activePane: "conversation", selectedPointId: undefined, drawerOpen: false });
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
    guidance: guidanceOf(view, ui.drawerOpen), activePane: ui.activePane, selectedPointId: ui.selectedPointId,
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
    labels: deferredAuthLabelsFor(props.copy.locale),
    onOpenChange: (open: boolean) => { patch({ drawerOpen: open }); },
    onClaimGuestDraft: claimAndRefresh(props, refreshAuth),
  };
}

function HostDrawer({ props, authStatus, drawerOpen, patch, refreshAuth }: Readonly<{ props: AgentBridgeHostProps; authStatus: AuthStatusView; drawerOpen: boolean; patch: PatchHost; refreshAuth: () => void }>) {
  return <DeferredAuthDrawer {...drawerProps(props, authStatus, drawerOpen, patch, refreshAuth)} />;
}

function useBridgeInstance(onBridgeReady: AgentBridgeHostProps["onBridgeReady"]): WorkbenchAgentBridge {
  const bridge = useMemo(() => createAgent(), []);
  useEffect(() => { onBridgeReady?.(bridge); }, [bridge, onBridgeReady]);
  return bridge;
}

/* The bridge's null value is an honest deselection: no point is selected. */
function selectPoint(patch: PatchHost): (pointId: string | null) => void {
  return (pointId) => { patch({ selectedPointId: pointId ?? undefined }); };
}

function useHostComposition(props: AgentBridgeHostProps) {
  const { state, patch } = useHostState();
  const { messages, append } = useMessages();
  const view = useSessionView(props.session);
  const [authStatus, refreshAuth] = useAuthStatus(props.ports, state.drawerOpen);
  const { onCommand } = useHostCommands(props.session, authStatus, patch);
  useBridgeInstance(props.onBridgeReady);
  const callbacks = workbenchCallbacks(props, patch, onCommand, append);
  return { state, patch, view, messages, authStatus, refreshAuth, callbacks };
}

function hostBody(props: AgentBridgeHostProps, host: ReturnType<typeof useHostComposition>) {
  return (
    <>
      <BridgeHandle session={props.session} copy={props.copy} view={host.view} onSelectPoint={selectPoint(host.patch)} />
      <ChatWorkbench {...workbenchProps(props, host.view, host.messages, host.state, host.callbacks)} />
    </>
  );
}

export function AgentBridgeHost(props: AgentBridgeHostProps) {
  const host = useHostComposition(props);
  const drawer = <HostDrawer props={props} authStatus={host.authStatus} drawerOpen={host.state.drawerOpen} patch={host.patch} refreshAuth={host.refreshAuth} />;
  return <>{hostBody(props, host)}{drawer}</>;
}
