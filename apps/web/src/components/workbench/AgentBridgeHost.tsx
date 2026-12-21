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
 *   any mutation or persistence.
 * - **Deferred-save discipline**: a guest's save opens `DeferredAuthDrawer`
 *   for the magic-link claim; a signed-in save dispatches directly.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createAgent } from "@ui-sdk/react/agent";
import { usePart, usePrimitive } from "@ui-sdk/react/primitive";
import type { ItineraryCommand, ItinerarySession, ItinerarySessionView } from "../../features/itinerary-session/contract";
import { useItinerarySession } from "../../features/itinerary-session/use-itinerary-session";
import { DeferredAuthDrawer } from "../../features/deferred-auth/DeferredAuthDrawer";
import type { AuthStatusView, V4RuntimePorts } from "../../platform/ports";
import { ChatWorkbench, type WorkbenchPane } from "./ChatWorkbench";
import type { GuidanceKey, WorkbenchCopy } from "./workbench-copy";
import type { WorkbenchMessage } from "./ChatTranscript";
import { workbenchSessionHandle } from "./agent-surface";

export interface WorkbenchSendPorts {
  readonly sendMessage: (text: string) => Promise<void>;
  readonly attachScreenshots: (files: readonly File[]) => Promise<void>;
}

export type AgentBridgeHostProps = Readonly<{
  copy: WorkbenchCopy;
  session: ItinerarySession;
  ports: V4RuntimePorts;
  send: WorkbenchSendPorts;
  magicLink: (email: string) => Promise<void>;
  onBridgeReady?: (bridge: WorkbenchAgentBridge) => void;
  onSendMessage?: (text: string) => void;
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

function userOrigin(): { details: { source: "user" } } {
  return { details: { source: "user" } };
}



/* Every command crossing the bridge channel is agent-origin by construction:
 * visitor commands never pass through `onCommandChange` — they enter through
 * the workbench callbacks with an explicit user origin instead. */
function agentOrigin(): { details: { source: "agent" } } {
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

type BridgeHandleProps = Readonly<{ session: ItinerarySession; copy: WorkbenchCopy; onSelectPoint: (pointId: string) => void; view: ItinerarySessionView }>;

function bridgeOptions(points: ReturnType<typeof agentPointsOf>, view: ItinerarySessionView, session: ItinerarySession, onSelectPoint: (pointId: string) => void) {
  return {
    points, stage: view.stage,
    onCommandChange: (command: ItineraryCommand) => { session.act(command, agentOrigin()); },
    onValueChange: (pointId: string | null) => { if (pointId !== null) onSelectPoint(pointId); },
  };
}

function BridgeHandle({ session, copy, onSelectPoint, view }: BridgeHandleProps) {
  const points = useMemo(() => agentPointsOf(view), [view]);
  const handle = usePrimitive(workbenchSessionHandle, bridgeOptions(points, view, session, onSelectPoint) as never);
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

function dispatchCommand(session: ItinerarySession, command: ItineraryCommand): void {
  session.act(command, userOrigin());
}

function commandIsSave(command: ItineraryCommand): command is Extract<ItineraryCommand, { type: "save_route" }> {
  return command.type === "save_route";
}

function commandVerdict(session: ItinerarySession, command: ItineraryCommand, authStatus: AuthStatusView): "dispatch" | "defer" {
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
    if (commandVerdict(session, command, authStatus) === "dispatch") dispatchCommand(session, command);
    else patch({ drawerOpen: true });
  };
  return { onCommand };
}

/* Busy means the fox is upstream of ANY draft: once clusters exist the
 * visitor keeps editing and saving while refinement continues. */
export function hostBusy(view: ItinerarySessionView): boolean {
  if (view.error !== undefined) return false;
  return view.stage !== "settled" && view.clusters.length === 0;
}

function workbenchCallbacks(props: AgentBridgeHostProps, patch: PatchHost, onCommand: (command: ItineraryCommand) => void, append: (text: string) => void) {
  return {
    onCommand,
    onPaneChange: (pane: WorkbenchPane) => { patch({ activePane: pane }); },
    onSelectPoint: (pointId: string) => { patch({ selectedPointId: pointId }); },
    onSelectChoice: (choiceId: string) => { onCommand({ type: "answer_clarification", choiceId }); },
    onSendMessage: (text: string) => { append(text); props.onSendMessage?.(text); void props.send.sendMessage(text); },
    onAttachScreenshots: (files: readonly File[]) => { void props.send.attachScreenshots(files); },
  };
}

function workbenchProps(props: AgentBridgeHostProps, view: ItinerarySessionView, messages: readonly WorkbenchMessage[], ui: HostUiState, callbacks: ReturnType<typeof workbenchCallbacks>) {
  return {
    copy: props.copy, view, messages,
    guidance: guidanceOf(view, ui.drawerOpen), activePane: ui.activePane, selectedPointId: ui.selectedPointId,
    busy: hostBusy(view), mapSurface: props.ports.mapSurface, className: props.className, ...callbacks,
  };
}

function claimAndRefresh(props: AgentBridgeHostProps, refreshAuth: () => void): () => Promise<void> {
  return async () => {
    await props.ports.workbench.claimGuestDraft(props.session.snapshot().sessionId);
    refreshAuth();
  };
}

function drawerProps(props: AgentBridgeHostProps, authStatus: AuthStatusView, drawerOpen: boolean, patch: PatchHost, refreshAuth: () => void) {
  return {
    open: drawerOpen, routeTitle: props.copy.saveTitleDefault, authStatus, onSendMagicLink: props.magicLink,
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

function selectPoint(patch: PatchHost): (pointId: string) => void {
  return (pointId) => { patch({ selectedPointId: pointId }); };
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
