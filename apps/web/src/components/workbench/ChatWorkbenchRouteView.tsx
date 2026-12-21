/**
 * `ChatWorkbenchRouteView` — the `/chat` runtime composition root. It owns
 * exactly one `ItinerarySession` per mount, hands it to `AgentBridgeHost`,
 * and replays the URL handoff (`?q=`, `?bangumiId=`/`?pointIds=`) exactly
 * once per mount. `?bangumiId` and `?pointIds` are read defensively from
 * the raw search record because the typed search schema they join in lands
 * with FE-T3D — both halves compose without either touching the other's file.
 *
 * Lifecycle discipline (StrictMode-safe):
 * - render is pure: no Session creation, no ports construction, no stream
 *   opening — render composes placeholders only;
 * - one mount effect creates the ports and the Session, and replays the
 *   handoff through the Session's own verbs; the cleanup disposes it;
 * - StrictMode's double-mount therefore exercises create → dispose → create
 *   for real, and the surviving Session is the one the second effect built.
 *
 * Transport discipline: the visitor's messages and the handoff flow through
 * `session.sendMessage` / `session.planPoints` on the Session's own stream —
 * there is no second transport anywhere in the composition (ADR-0013).
 *
 * Session creation is injectable so behavior tests run the identical
 * composition over the in-memory ports; production defaults live in
 * `workbench-runtime.ts`.
 */

import { useEffect, useRef, useState } from "react";
import type { V4RuntimePorts } from "../../platform/ports";
import type { ItinerarySession } from "../../features/itinerary-session/contract";
import { LocaleProvider, useLocale } from "../../i18n/LocaleProvider";
import { AgentBridgeHost, type WorkbenchAgentBridge } from "./AgentBridgeHost";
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

interface MountedRuntime {
  readonly ports: V4RuntimePorts;
  readonly session: ItinerarySession;
}

function csvPointIds(rawSearch: Record<string, unknown> | undefined): string[] {
  const raw = rawSearch?.pointIds;
  if (typeof raw === "string") return raw.split(",").map((id) => id.trim()).filter((id) => id !== "");
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string" && id !== "") : [];
}

function handoffOf(search: ChatRouteSearch, rawSearch: Record<string, unknown> | undefined): { q: string; pointIds: readonly string[] } {
  return { q: search.q?.trim() ?? "", pointIds: csvPointIds(rawSearch) };
}

/* The handoff fires into the freshly mounted Session exactly once: it lives
 * inside the mount effect, so React's render discipline (rerenders,
 * StrictMode double-render) never replays it — only a genuine unmount and
 * remount does. Every verb failure is contained inside the Session; nothing
 * here floats unhandled. */
async function replayHandoff(session: ItinerarySession, handoff: { q: string; pointIds: readonly string[] }): Promise<void> {
  const origin = { details: { source: "user" as const } };
  if (handoff.pointIds.length > 0) await session.planPoints(handoff.pointIds, origin).catch(() => undefined);
  if (handoff.q !== "") await session.sendMessage(handoff.q, origin).catch(() => undefined);
}

/* The mount effect closes over the FIRST render's props by design: the
 * handoff is a mount-time event, so prop updates must never replay it. The
 * lazy ref captures them without listing them as effect dependencies. */
function useInitialProps(props: ChatWorkbenchRouteViewProps): ChatWorkbenchRouteViewProps {
  const captured = useRef<ChatWorkbenchRouteViewProps | undefined>(undefined);
  captured.current ??= props;
  return captured.current;
}

function buildRuntime(initial: ChatWorkbenchRouteViewProps): MountedRuntime {
  const ports = (initial.buildPorts ?? createBrowserWorkbenchPorts)();
  const sessionId = initial.search.session ?? nextWorkbenchSessionId();
  return { ports, session: (initial.buildSession ?? createWorkbenchSession)(sessionId, ports) };
}

function mountEffectBody(initial: ChatWorkbenchRouteViewProps, setRuntime: (next: MountedRuntime | undefined) => void): () => void {
  const runtime = buildRuntime(initial);
  setRuntime(runtime);
  void replayHandoff(runtime.session, handoffOf(initial.search, initial.rawSearch));
  return () => {
    runtime.session.dispose();
    setRuntime(undefined);
  };
}

function useMountedRuntime(props: ChatWorkbenchRouteViewProps): MountedRuntime | undefined {
  const [runtime, setRuntime] = useState<MountedRuntime | undefined>(undefined);
  const initial = useInitialProps(props);
  useEffect(() => mountEffectBody(initial, setRuntime), [initial]);
  return runtime;
}

function hostPropsOf(props: ChatWorkbenchRouteViewProps, runtime: MountedRuntime, locale: ReturnType<typeof useLocale>) {
  return {
    copy: workbenchCopyFor(locale), session: runtime.session, ports: runtime.ports,
    magicLink: props.magicLink ?? sendWorkbenchMagicLink, onBridgeReady: props.onBridgeReady, className: "h-dvh",
  };
}

function RouteViewInner(props: ChatWorkbenchRouteViewProps) {
  const locale = useLocale();
  const runtime = useMountedRuntime(props);
  if (runtime === undefined) return null;
  return <AgentBridgeHost {...hostPropsOf(props, runtime, locale)} />;
}

/** The `/chat` workbench under the shared locale provider. */
export function ChatWorkbenchRouteView(props: ChatWorkbenchRouteViewProps) {
  return (
    <LocaleProvider>
      <RouteViewInner {...props} />
    </LocaleProvider>
  );
}
