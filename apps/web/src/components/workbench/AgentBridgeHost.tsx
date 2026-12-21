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

import { Suspense, lazy, useEffect, useRef, useState } from "react";
import type { CommandOrigin, ItineraryCommand, ItinerarySession, ItinerarySessionView } from "../../features/itinerary-session/contract";
import { useItinerarySession } from "../../features/itinerary-session/use-itinerary-session";
import type { AuthStatusView, V4RuntimePorts } from "../../platform/ports";
import { ChatWorkbench, type WorkbenchPane } from "./ChatWorkbench";
import type { GuidanceKey, WorkbenchCopy } from "./workbench-copy";
import { deferredAuthLabelsFor } from "./workbench-copy";
import type { WorkbenchMessage } from "./ChatTranscript";
import type { WorkbenchAgentBridge } from "./bridge-module";

/* Two subsystems load strictly on demand — neither is needed for the
 * interactive first paint of `/chat`:
 * - the agent bridge (`@ui-sdk` agent kernel + primitive renderer) is
 *   agent-facing chrome: a visually-hidden handle the fox agent reaches;
 *   the visitor's workbench runs entirely on direct Session verbs.
 * - the deferred-auth drawer opens only when a guest taps Save.
 * Both arrive within milliseconds in practice (prefetch heuristics aside),
 * and the ui-sdk act tests await the bridge handle through `waitFor`. */
const LazyBridgeModule = lazy(async () => import("./bridge-module"));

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


function useMessages() {
  const [messages, setMessages] = useState<readonly WorkbenchMessage[]>([]);
  const counter = useRef(0);
  const append = (text: string): void => {
    counter.current += 1;
    setMessages((current) => [...current, { id: `turn-${String(counter.current)}`, role: "user", text }]);
  };
  return { messages, append };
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

function useHostComposition(props: AgentBridgeHostProps) {
  const { state, patch } = useHostState();
  const { messages, append } = useMessages();
  const view = useSessionView(props.session);
  const [authStatus, refreshAuth] = useAuthStatus(props.ports, state.drawerOpen);
  const { onCommand } = useHostCommands(props.session, authStatus, patch);
  const callbacks = workbenchCallbacks(props, patch, onCommand, append);
  return { state, patch, view, messages, authStatus, refreshAuth, callbacks };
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
      <Suspense fallback={null}><LazyBridgeModule {...bridgePropsOf(props, host)} /></Suspense>
      <ChatWorkbench {...workbenchProps(props, host.view, host.messages, host.state, host.callbacks)} />
    </>
  );
}

export function AgentBridgeHost(props: AgentBridgeHostProps) {
  const host = useHostComposition(props);
  const drawer = <HostDrawer props={props} authStatus={host.authStatus} drawerOpen={host.state.drawerOpen} patch={host.patch} refreshAuth={host.refreshAuth} />;
  return <>{hostBody(props, host)}{drawer}</>;
}
