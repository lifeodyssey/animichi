/**
 * The production wiring facts of the `/chat` workbench: how the runtime
 * ports, the session identity and the magic-link seam are built in the
 * browser. Kept out of `routes/chat.tsx` so the route stays under its
 * 25-line composition budget, and injectable in `ChatWorkbenchRouteView` so
 * the behavior tests run the identical composition over in-memory ports.
 */

import { createItinerarySession, type ItinerarySessionDeps } from "../../features/itinerary-session/session";
import { authHeaders } from "../../lib/auth/auth-session";
import { BrowserGeoAdapter } from "../../platform/geo";
import { createIndexedDbGuestStore } from "../../platform/guest-store/indexeddb";
import { createBrowserShareExportAdapter } from "../../platform/share/browser";
import { createEdgeHttpWorkbenchGateway } from "../../platform/workbench/edge-http";
import { sessionHeaders } from "../../features/chat/session-headers";
import { DEFAULT_LOCALE, isLocale, type Locale } from "../../i18n/locales";
import { mapUiLocale } from "../../lib/map/map-locale";
import type { MapFocusTarget, MapBoundsTarget, MapSurfacePort, V4RuntimePorts } from "../../platform/ports";

/* The map surface is a client-only post-mount subsystem: its adapter and
 * the pmtiles style descriptor load when the canvas mounts, never in the
 * route entry and never blocking the ports bundle — SSR cannot mount a
 * canvas, the canvas region simply waits empty while the surface attaches
 * (the accessible point list next to it is interactive throughout), and
 * awaiting these chunks here would stall session attachment behind a
 * network waterfall the composer never needed. */
function documentLocale(): Locale {
  if (typeof document === "undefined") return DEFAULT_LOCALE;
  const lang = document.documentElement.lang;
  return isLocale(lang) ? lang : DEFAULT_LOCALE;
}

async function loadMapSurface(): Promise<MapSurfacePort> {
  const [{ createMapLibreSurfaceAdapter }, { createMapStyleInput }] = await Promise.all([
    import("../../platform/map-surface/maplibre"),
    import("../../lib/map/map-style"),
  ]);
  return createMapLibreSurfaceAdapter({ style: createMapStyleInput("pmtiles"), locale: mapUiLocale(documentLocale()) });
}

type QueuedCall = (surface: MapSurfacePort) => void;

type LazyState =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "ready"; surface: MapSurfacePort }
  | { phase: "failed" };

/* `loading` dedups the adapter import across unmount/remount cycles: it is
 * cleared only when a settle actually mounts its adapter (a mounted-then-
 * unmounted adapter is dead and the next mount must load a fresh one), so a
 * mount canceled before its load settles reuses the same pristine adapter
 * instead of paying for the chunks twice. */
interface LazyCell {
  state: LazyState;
  generation: number;
  queued: QueuedCall[];
  loading: Promise<MapSurfacePort | undefined> | undefined;
}

function lazyStatus(state: LazyState): "loading" | "ready" | "failed" {
  if (state.phase === "ready") return state.surface.status();
  return state.phase === "failed" ? "failed" : "loading";
}

function forwardLazy(cell: LazyCell, call: QueuedCall): void {
  if (cell.state.phase === "ready") call(cell.state.surface);
  else if (cell.state.phase !== "failed") cell.queued.push(call);
}

/* A failed load must never memoize in `cell.loading`: the verdict is a
 * network accident, not a fact of the deployment, and the next mount after
 * an unmount deserves a fresh try at the chunks instead of inheriting a
 * permanently broken adapter slot. The identity guard keeps a stale failure
 * from clearing a NEWER load that already replaced the slot. */
function releaseFailedLoad(cell: LazyCell, promise: Promise<MapSurfacePort | undefined>, surface: MapSurfacePort | undefined): MapSurfacePort | undefined {
  if (surface === undefined && cell.loading === promise) cell.loading = undefined;
  return surface;
}

function pendingSurface(cell: LazyCell): Promise<MapSurfacePort | undefined> {
  if (cell.loading !== undefined) return cell.loading;
  const tracked = loadMapSurface().catch(() => undefined);
  cell.loading = tracked;
  void tracked.then((surface) => releaseFailedLoad(cell, tracked, surface));
  return tracked;
}

/* Cancellation is checked BEFORE anything else: a settle whose generation
 * `unmount` already invalidated touches neither the state nor the queue —
 * the canceling `unmount` itself already dropped the dead cycle's queued
 * calls, and anything queued since belongs to a newer mount cycle this
 * stale settle has no business knowing about. The pristine adapter stays in
 * `cell.loading` for that newer mount to reuse. An active
 * settle that came back empty-handed degrades the port to "failed" and drops
 * the queue with it; one that came back with an adapter consumes the loader
 * slot (the adapter is now bound to this mount), replays every queued
 * camera/point call in order — the surface state is a pure function of the
 * latest sync, focus and bounds, so replaying all of them is replaying none
 * of the stale ones — and mounts the canvas. */
async function settleLazySurface(cell: LazyCell, generation: number, container: HTMLElement, surface: MapSurfacePort | undefined): Promise<void> {
  if (cell.generation !== generation) return undefined;
  if (surface === undefined) { cell.state = { phase: "failed" }; cell.queued.length = 0; return undefined; }
  cell.state = { phase: "ready", surface };
  cell.loading = undefined;
  for (const call of cell.queued.splice(0)) call(surface);
  return surface.mount(container);
}

async function mountLazySurface(cell: LazyCell, container: HTMLElement): Promise<void> {
  if (cell.state.phase === "ready") return cell.state.surface.mount(container);
  if (cell.state.phase === "failed") return undefined;
  cell.state = { phase: "loading" };
  return settleLazySurface(cell, cell.generation, container, await pendingSurface(cell));
}

function unmountLazySurface(cell: LazyCell): void {
  if (cell.state.phase === "ready") cell.state.surface.unmount();
  cell.state = { phase: "idle" };
  /* The canceled mount's queued calls die with it — here, in the one place
   * that owns the cancellation — never in the stale settle, which must
   * leave the queue alone because calls queued for a NEWER mount cycle
   * already share the same array. */
  cell.queued.length = 0;
  cell.generation += 1;
}

/* A synchronous lazy port: the proxy exists the moment the ports bundle is
 * built, the real surface attaches behind it on first mount. A failed load
 * degrades the port to "failed" — subsequent map mutations drop quietly
 * instead of throwing, so the workbench mount never breaks and the
 * accessible point list next to the canvas stays fully interactive. */
type Points = Parameters<MapSurfacePort["syncPoints"]>[0];

function lazyHandlers(cell: LazyCell) {
  return {
    syncPoints: (points: Points, firstSymbolId: string | undefined, selectedPointId?: string, routeColor?: string) => { forwardLazy(cell, (surface) => { surface.syncPoints(points, firstSymbolId, selectedPointId, routeColor); }); },
    focus: (target: MapFocusTarget) => { forwardLazy(cell, (surface) => { surface.focus(target); }); },
    fitBounds: (bounds: MapBoundsTarget) => { forwardLazy(cell, (surface) => { surface.fitBounds(bounds); }); },
  };
}

function lazyMapSurface(): MapSurfacePort {
  const cell: LazyCell = { state: { phase: "idle" }, generation: 0, queued: [], loading: undefined };
  return {
    mount: (container) => mountLazySurface(cell, container),
    unmount: () => { unmountLazySurface(cell); },
    status: () => lazyStatus(cell.state),
    ...lazyHandlers(cell),
  };
}

/* The bearer rides every v2 request the moment the visitor is signed in:
 * auth status, deferred claim and saved-route writes all fail closed at
 * the edge without it — the gateway cannot invent the credential. Text
 * turns ride the production agent tier (`POST /v1/chat`): the fox that
 * actually answers, with the Session offer, bearer, BYOK credential,
 * Turnstile token and locale headers the v1 chat page already carried. */
function workbenchChatHeaders(offer: { readonly sessionId: string; readonly turnId: string }): Promise<Record<string, string>> {
  const locale = typeof document === "undefined" ? "ja" : document.documentElement.lang || "ja";
  return sessionHeaders({ sessionId: offer.sessionId, turnId: offer.turnId })
    .then((headers) => ({ ...headers, "x-locale": locale }));
}

function productionGateway(): V4RuntimePorts["workbench"] {
  return createEdgeHttpWorkbenchGateway({
    headers: () => authHeaders(),
    chatMode: "agent",
    chatHeaders: workbenchChatHeaders,
  });
}

/** The runtime port bundle for the browser: edge gateway, IndexedDB guest
 * store, the persistent MapLibre surface, the 9:16 share exporter and the
 * production geolocation adapter. Synchronous by contract: the session and
 * composer attach on the first mount effect, and every heavyweight
 * subsystem (map chunks, auth SDK, share exporter) loads behind its own
 * demand boundary instead of stalling the bundle. */
export function createBrowserWorkbenchPorts(): V4RuntimePorts {
  return {
    workbench: productionGateway(),
    guestStore: createIndexedDbGuestStore(),
    mapSurface: lazyMapSurface(),
    shareExport: createBrowserShareExportAdapter(),
    geo: BrowserGeoAdapter,
  };
}

/** One fresh workbench session identity: a canonical RFC 4122 UUID, because
 * the edge's session stores key on it verbatim — an in-memory counter hands
 * every visitor in every browser the same `workbench-1` and the second one
 * is refused entry to the first visitor's session. The UUID shape is also
 * what `POST /v1/chat`'s canonical-conversation-id door enforces, so the
 * same id rides both transports. */
export function nextWorkbenchSessionId(): string {
  return crypto.randomUUID();
}

/** Create the live headless Session over the browser ports. */
export function createWorkbenchSession(sessionId: string, ports: V4RuntimePorts): ReturnType<typeof createItinerarySession> {
  const deps: ItinerarySessionDeps = { sessionId, ports };
  return createItinerarySession(deps);
}

/** The magic-link seam of the deferred save: the callback returns to the
 * current workbench URL so the magic-link tap lands back on `/chat`. */
export async function sendWorkbenchMagicLink(email: string): Promise<void> {
  const callbackURL = typeof location === "undefined" ? "/chat" : `${location.origin}${location.pathname}${location.search}`;
  /* The magic-link write path stays dynamically imported on Save. The read
   * path is separate: `authHeaders()` probes an existing Neon Auth session
   * through the same client whenever Neon Auth is configured (the
   * signed-out verdict is negative-cached briefly in `auth-session`), so on
   * configured deployments the SDK arrives with the first gateway request
   * either way — and on unconfigured ones it never downloads at all. */
  const { sendMagicLink } = await import("../../lib/auth/neon-auth");
  const result = await sendMagicLink({ email, callbackURL });
  if (typeof result === "object") throw new Error(result.error);
}
