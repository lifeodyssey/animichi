/**
 * `ChatWorkbenchRouteView` — the `/chat` runtime composition root. It owns
 * exactly one `ItinerarySession` and one send transport per mount, hands
 * them to `AgentBridgeHost`, and replays the URL handoff (`?q=`,
 * `?bangumiId=`/`?pointIds=`) exactly once per mount. `?bangumiId` and
 * `?pointIds` are read defensively from the raw search record because the
 * typed search schema they join in lands with FE-T3D — both halves compose
 * without either touching the other's file.
 *
 * Session creation is injectable so behavior tests run the identical
 * composition over the in-memory ports; production defaults live in
 * `workbench-runtime.ts`.
 */

import { useEffect, useRef } from "react";
import type { SessionStreamTransport, V4RuntimePorts } from "../../platform/ports";
import type { ItinerarySession } from "../../features/itinerary-session/contract";
import { LocaleProvider, useLocale } from "../../i18n/LocaleProvider";
import { AgentBridgeHost, type WorkbenchAgentBridge, type WorkbenchSendPorts } from "./AgentBridgeHost";
import { workbenchCopyFor } from "./workbench-copy";
import { createBrowserWorkbenchPorts, createWorkbenchSession, nextWorkbenchSessionId, sendWorkbenchMagicLink } from "./workbench-runtime";

export interface ChatRouteSearch {
  readonly q?: string;
  readonly session?: string;
  readonly route?: string;
}

export type ChatWorkbenchRouteViewProps = Readonly<{
  search: ChatRouteSearch;
  rawSearch?: Record<string, unknown>;
  buildPorts?: () => V4RuntimePorts;
  buildSession?: (sessionId: string, ports: V4RuntimePorts) => ItinerarySession;
  magicLink?: (email: string) => Promise<void>;
  onBridgeReady?: (bridge: WorkbenchAgentBridge) => void;
}>;

function csvPointIds(rawSearch: Record<string, unknown> | undefined): string[] {
  const raw = rawSearch?.pointIds;
  if (typeof raw === "string") return raw.split(",").map((id) => id.trim()).filter((id) => id !== "");
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string" && id !== "") : [];
}

function useWorkbenchRuntime(props: ChatWorkbenchRouteViewProps) {
  const runtime = useRef<{ ports: V4RuntimePorts; session: ItinerarySession; transport: Promise<SessionStreamTransport> | undefined } | undefined>(undefined);
  if (runtime.current === undefined) {
    const ports = (props.buildPorts ?? createBrowserWorkbenchPorts)();
    const sessionId = props.search.session ?? nextWorkbenchSessionId();
    runtime.current = { ports, session: (props.buildSession ?? createWorkbenchSession)(sessionId, ports), transport: undefined };
  }
  return runtime.current;
}

function useSessionDisposal(session: ItinerarySession): void {
  useEffect(() => () => { session.dispose(); }, [session]);
}

function sendPortsFor(ports: V4RuntimePorts, sessionId: string, transportRef: { transport: Promise<SessionStreamTransport> | undefined }): WorkbenchSendPorts {
  return {
    sendMessage: async (text) => { await (await openSendTransport(ports, sessionId, transportRef)).send(text); },
    attachScreenshots: async (files) => { await ports.workbench.recognizeScreenshots(files.map((file) => file as Blob)); },
  };
}

function openSendTransport(ports: V4RuntimePorts, sessionId: string, runtime: { transport: Promise<SessionStreamTransport> | undefined }): Promise<SessionStreamTransport> {
  runtime.transport ??= ports.workbench.openSessionStream(sessionId).catch((error: unknown) => {
    runtime.transport = undefined;
    throw error;
  });
  return runtime.transport;
}

function useWorkbenchHandoff(search: ChatRouteSearch, rawSearch: Record<string, unknown> | undefined, ports: V4RuntimePorts, send: WorkbenchSendPorts): void {
  const fired = useRef(false);
  useEffect(() => {
    if (fired.current) return;
    fired.current = true;
    const pointIds = csvPointIds(rawSearch);
    if (search.q !== undefined && search.q !== "") void send.sendMessage(search.q).catch(() => undefined);
    if (pointIds.length > 0) void ports.workbench.planGuestItinerary({ pointIds });
  }, [search, rawSearch, ports, send]);
}

function useSendPorts(ports: V4RuntimePorts, sessionId: string, runtime: { transport: Promise<SessionStreamTransport> | undefined }): WorkbenchSendPorts {
  const send = useRef<WorkbenchSendPorts | undefined>(undefined);
  send.current ??= sendPortsFor(ports, sessionId, runtime);
  return send.current;
}

function routeHostProps(props: ChatWorkbenchRouteViewProps, runtime: ReturnType<typeof useWorkbenchRuntime>, send: WorkbenchSendPorts, locale: ReturnType<typeof useLocale>) {
  return {
    copy: workbenchCopyFor(locale), session: runtime.session, ports: runtime.ports, send,
    magicLink: props.magicLink ?? sendWorkbenchMagicLink, onBridgeReady: props.onBridgeReady, className: "h-dvh",
  };
}

function RouteViewInner(props: ChatWorkbenchRouteViewProps) {
  const locale = useLocale();
  const runtime = useWorkbenchRuntime(props);
  useSessionDisposal(runtime.session);
  const send = useSendPorts(runtime.ports, runtime.session.snapshot().sessionId, runtime);
  useWorkbenchHandoff(props.search, props.rawSearch, runtime.ports, send);
  return <AgentBridgeHost {...routeHostProps(props, runtime, send, locale)} />;
}

/** The `/chat` workbench under the shared locale provider. */
export function ChatWorkbenchRouteView(props: ChatWorkbenchRouteViewProps) {
  return (
    <LocaleProvider>
      <RouteViewInner {...props} />
    </LocaleProvider>
  );
}
