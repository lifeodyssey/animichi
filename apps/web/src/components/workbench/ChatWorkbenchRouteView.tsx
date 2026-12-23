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
import type { ItinerarySession, ItinerarySessionView } from "../../features/itinerary-session/contract";
import { useLocale } from "../../i18n/LocaleProvider";
import { AgentBridgeHost, type WorkbenchAgentBridge } from "./AgentBridgeHost";
import { ChatWorkbench } from "./ChatWorkbench";
import { workbenchCopyFor, type WorkbenchCopy } from "./workbench-copy";
import { createBrowserWorkbenchPorts, createWorkbenchSession, nextWorkbenchSessionId, sendWorkbenchMagicLink } from "./workbench-runtime";

export interface ChatRouteSearch {
  readonly q?: string;
  readonly session?: string;
  readonly route?: string;
}

export type ChatWorkbenchRouteViewProps = Readonly<{
  search: ChatRouteSearch;
  rawSearch?: Record<string, unknown>;
  buildPorts?: () => V4RuntimePorts | Promise<V4RuntimePorts>;
  buildSession?: (sessionId: string, ports: V4RuntimePorts) => ItinerarySession;
  magicLink?: (email: string) => Promise<void>;
  onBridgeReady?: (bridge: WorkbenchAgentBridge) => void;
}>;

interface MountedRuntime {
  readonly ports: V4RuntimePorts;
  readonly session: ItinerarySession;
  readonly sessionId: string;
}

function csvPointIds(rawSearch: Record<string, unknown> | undefined): string[] {
  const raw = rawSearch?.pointIds;
  if (typeof raw === "string") return raw.split(",").map((id) => id.trim()).filter((id) => id !== "");
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string" && id !== "") : [];
}

function handoffOf(search: ChatRouteSearch, rawSearch: Record<string, unknown> | undefined): { q: string; pointIds: readonly string[] } {
  return { q: search.q?.trim() ?? "", pointIds: csvPointIds(rawSearch) };
}

/* The minted session id belongs in the address bar the moment the runtime
 * lands: an intentional reload or the settings round trip reads `?session=`
 * and resumes the SAME session instead of colliding into a fresh mint, and
 * the one-shot handoff parameters (`?q=`, `?pointIds=`) come off the URL
 * once dispatched so the reload does not replay them into the replayed
 * session. Pure for testability; the effect performs the replaceState. */
export function sessionPreservedHref(href: string, sessionId: string, sessionCameFromUrl: boolean): string {
  const url = new URL(href, "https://animichi.app");
  if (!sessionCameFromUrl) url.searchParams.set("session", sessionId);
  url.searchParams.delete("q");
  url.searchParams.delete("pointIds");
  url.searchParams.delete("bangumiId");
  return url.pathname + url.search + url.hash;
}

function preserveSessionUrl(sessionId: string, sessionCameFromUrl: boolean): void {
  if (typeof window === "undefined") return;
  const next = sessionPreservedHref(window.location.href, sessionId, sessionCameFromUrl);
  if (next !== window.location.pathname + window.location.search + window.location.hash) {
    /* TanStack Router keys its history entries in `history.state` — writing
     * null here would orphan the entry's `__TSR_index` and key, so the state
     * object rides the replacement verbatim. */
    window.history.replaceState(window.history.state, "", next);
  }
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

async function buildRuntime(initial: ChatWorkbenchRouteViewProps): Promise<MountedRuntime> {
  const ports = await (initial.buildPorts ?? createBrowserWorkbenchPorts)();
  const sessionId = initial.search.session ?? nextWorkbenchSessionId();
  return { ports, session: (initial.buildSession ?? createWorkbenchSession)(sessionId, ports), sessionId };
}

/* Ports construction is injectable and may be async in tests, so the build
 * may resolve after an unmount: a stale build is disposed on arrival and
 * never rendered — a Session must never outlive its mount. In production
 * the bundle is synchronous (the map surface attaches behind its own lazy
 * proxy), so the runtime lands with the first effect flush. */
function settleRuntime(state: { live: boolean; mounted: MountedRuntime | undefined }, runtime: MountedRuntime, initial: ChatWorkbenchRouteViewProps, setRuntime: (next: MountedRuntime | undefined) => void): void {
  if (!state.live) { runtime.session.dispose(); return; }
  state.mounted = runtime;
  setRuntime(runtime);
  /* The session id lands in the address bar the moment the runtime mounts —
   * NOT when the handoff's multi-second answer settles: a reload, the
   * settings round trip or a magic-link departure DURING the first turn
   * already reads `?session=` and resumes this session instead of replaying
   * `?q=` into a second mint. */
  preserveSessionUrl(runtime.sessionId, initial.search.session !== undefined);
  void replayHandoff(runtime.session, handoffOf(initial.search, initial.rawSearch));
}

function mountEffectBody(initial: ChatWorkbenchRouteViewProps, setRuntime: (next: MountedRuntime | undefined) => void): () => void {
  const state = { live: true, mounted: undefined as MountedRuntime | undefined };
  void buildRuntime(initial).then((runtime) => { settleRuntime(state, runtime, initial, setRuntime); }).catch(() => undefined);
  return () => {
    state.live = false;
    state.mounted?.session.dispose();
    setRuntime(undefined);
  };
}

function useMountedRuntime(props: ChatWorkbenchRouteViewProps): { readonly runtime: MountedRuntime | undefined; readonly initial: ChatWorkbenchRouteViewProps } {
  const [runtime, setRuntime] = useState<MountedRuntime | undefined>(undefined);
  const initial = useInitialProps(props);
  useEffect(() => mountEffectBody(initial, setRuntime), [initial]);
  return { runtime, initial };
}

/* The consumed `?q=` handoff is the first user bubble of the conversation:
 * the composer echo never fires for it (no visitor typed it), yet it IS the
 * turn the fox is answering, so the host seeds it once — captured in the
 * first render's props like the rest of the handoff. */
/* Dev-mock only: the showcase's Uji bridge stop carries a reality photo so
 * the Act 2 postcard exercises the split-curtain. Folded out of production
 * builds by the compile-time flag; production sends no field photos here. */
function useDevFieldPhotoUrls(): Readonly<Record<string, string>> | undefined {
  const [urls, setUrls] = useState<Readonly<Record<string, string>> | undefined>(undefined);
  useEffect(() => {
    if (!__ANIMICHI_DEV_MOCK__) return undefined;
    let live = true;
    void import("../../mocks/data").then((mocks) => { if (live) setUrls(mocks.MOCK_FIELD_PHOTO_URLS); });
    return () => { live = false; };
  }, []);
  return urls;
}

function hostPropsOf(props: ChatWorkbenchRouteViewProps, runtime: MountedRuntime, locale: ReturnType<typeof useLocale>, initial: ChatWorkbenchRouteViewProps, fieldPhotoUrls: Readonly<Record<string, string>> | undefined) {
  return {
    copy: workbenchCopyFor(locale), session: runtime.session, ports: runtime.ports,
    magicLink: props.magicLink ?? sendWorkbenchMagicLink, onBridgeReady: props.onBridgeReady, className: "h-full", fieldPhotoUrls,
    initialUserMessage: handoffOf(initial.search, initial.rawSearch).q === "" ? undefined : handoffOf(initial.search, initial.rawSearch).q,
  };
}

/* The SSR/prerender posture: the FULL Washi shell — panes, guidance, empty
 * transcript, composer — with every verb inert, because no Session may be
 * constructed during render (its constructor opens the stream). The first
 * client render re-renders this identical shell, so hydration matches
 * byte-for-byte; milliseconds later the mount effect swaps in the live
 * host. Nothing here is a placeholder rectangle: the visitor reads the
 * real workbench while the runtime attaches. */
const INERT_VIEW: ItinerarySessionView = {
  sessionId: "prelude", stage: "idle", seed: undefined, clusters: [], microBlocks: [],
  error: undefined, undoAvailableUntil: undefined, turnActive: false, revision: 0,
};

/* One shared no-op: a read-only prelude has no commands to run, no panes to
 * switch and no messages to send, and spelling it once keeps it that way. */
function inertNoop(): void {
  return undefined;
}
const INERT = Object.freeze({ command: inertNoop, nothing: inertNoop, pane: inertNoop });

/* The prelude composer is DISABLED, not merely inert: an enabled textarea
 * whose send is a no-op would silently wipe whatever the visitor typed in
 * the milliseconds before the runtime attaches. `composerDisabled` blocks
 * input without the busy hint — no turn is in flight, so announcing "the
 * fox is thinking" would lie to sighted visitors and screen readers alike,
 * and the swap to the live host flips it interactive with zero visual
 * difference. */
function shellPropsOf(copy: WorkbenchCopy, className: string | undefined) {
  return {
    copy, view: INERT_VIEW, messages: [], guidance: "guidanceIdle" as const, activePane: "conversation" as const,
    composerDisabled: true,
    onPaneChange: INERT.pane, onCommand: INERT.command, onSendMessage: INERT.nothing, onAttachScreenshots: INERT.nothing, className,
  };
}

function RouteViewInner(props: ChatWorkbenchRouteViewProps) {
  const locale = useLocale();
  const { runtime, initial } = useMountedRuntime(props);
  const fieldPhotoUrls = useDevFieldPhotoUrls();
  if (runtime === undefined) return <ChatWorkbench {...shellPropsOf(workbenchCopyFor(locale), "h-full")} />;
  return <AgentBridgeHost {...hostPropsOf(props, runtime, locale, initial, fieldPhotoUrls)} />;
}

/** The `/chat` workbench, nested inside `_stage`: the layout's single
 * `LocaleProvider` is the language in force — a second one here would freeze
 * the workbench in the mount-time locale while the in-place settings dialog
 * switches the shell around it. */
export function ChatWorkbenchRouteView(props: ChatWorkbenchRouteViewProps) {
  return <RouteViewInner {...props} />;
}
