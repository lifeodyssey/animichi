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
import type { MapFocusTarget, MapBoundsTarget, MapSurfacePort, V4RuntimePorts } from "../../platform/ports";

/* The map surface is a client-only post-mount subsystem: its adapter and
 * the pmtiles style descriptor load when the canvas mounts, never in the
 * route entry and never blocking the ports bundle — SSR cannot mount a
 * canvas, the schematic preview fills the pane while the surface attaches,
 * and awaiting these chunks here would stall session attachment behind a
 * network waterfall the composer never needed. */
async function loadMapSurface(): Promise<MapSurfacePort> {
  const [{ createMapLibreSurfaceAdapter }, { createMapStyle }] = await Promise.all([
    import("../../platform/map-surface/maplibre"),
    import("../../lib/map/map-style"),
  ]);
  return createMapLibreSurfaceAdapter({ style: createMapStyle("pmtiles") });
}

type QueuedCall = (surface: MapSurfacePort) => void;

type LazyState =
  | { phase: "idle" }
  | { phase: "loading"; pending: Promise<MapSurfacePort | undefined> }
  | { phase: "ready"; surface: MapSurfacePort }
  | { phase: "failed" };

interface LazyCell {
  state: LazyState;
  generation: number;
  queued: QueuedCall[];
}

function lazyStatus(state: LazyState): "loading" | "ready" | "failed" {
  if (state.phase === "ready") return state.surface.status();
  return state.phase === "failed" ? "failed" : "loading";
}

function forwardLazy(cell: LazyCell, call: QueuedCall): void {
  if (cell.state.phase === "ready") call(cell.state.surface);
  else if (cell.state.phase !== "failed") cell.queued.push(call);
}

function pendingSurface(cell: LazyCell): Promise<MapSurfacePort | undefined> {
  if (cell.state.phase === "loading") return cell.state.pending;
  const pending = loadMapSurface().catch(() => undefined);
  cell.state = { phase: "loading", pending };
  return pending;
}

/* Mount awaits the one in-flight load, replays every queued camera/point
 * call in order (the surface state is a pure function of the latest sync,
 * focus and bounds, so replaying all of them is replaying none of the
 * stale ones), and skips the canvas mount entirely when `unmount` landed
 * first — a canceled mount never attaches a dead container. */
async function settleLazySurface(cell: LazyCell, generation: number, container: HTMLElement, surface: MapSurfacePort | undefined): Promise<void> {
  if (surface === undefined) { cell.state = { phase: "failed" }; return undefined; }
  cell.state = { phase: "ready", surface };
  for (const call of cell.queued.splice(0)) call(surface);
  if (cell.generation === generation) return surface.mount(container);
}

async function mountLazySurface(cell: LazyCell, container: HTMLElement): Promise<void> {
  if (cell.state.phase === "ready") return cell.state.surface.mount(container);
  if (cell.state.phase === "failed") return undefined;
  return settleLazySurface(cell, cell.generation, container, await pendingSurface(cell));
}

function unmountLazySurface(cell: LazyCell): void {
  if (cell.state.phase === "ready") cell.state.surface.unmount();
  cell.state = { phase: "idle" };
  cell.generation += 1;
}

/* A synchronous lazy port: the proxy exists the moment the ports bundle is
 * built, the real surface attaches behind it on first mount. A failed load
 * degrades to "failed" — the pane shows its schematic preview instead of
 * breaking the workbench mount. */
type Points = Parameters<MapSurfacePort["syncPoints"]>[0];

function lazyHandlers(cell: LazyCell) {
  return {
    syncPoints: (points: Points, firstSymbolId: string | undefined) => { forwardLazy(cell, (surface) => { surface.syncPoints(points, firstSymbolId); }); },
    focus: (target: MapFocusTarget) => { forwardLazy(cell, (surface) => { surface.focus(target); }); },
    fitBounds: (bounds: MapBoundsTarget) => { forwardLazy(cell, (surface) => { surface.fitBounds(bounds); }); },
  };
}

function lazyMapSurface(): MapSurfacePort {
  const cell: LazyCell = { state: { phase: "idle" }, generation: 0, queued: [] };
  return {
    mount: (container) => mountLazySurface(cell, container),
    unmount: () => { unmountLazySurface(cell); },
    status: () => lazyStatus(cell.state),
    ...lazyHandlers(cell),
  };
}

/** The runtime port bundle for the browser: edge gateway, IndexedDB guest
 * store, the persistent MapLibre surface, the 9:16 share exporter and the
 * production geolocation adapter. Synchronous by contract: the session and
 * composer attach on the first mount effect, and every heavyweight
 * subsystem (map chunks, auth SDK, share exporter) loads behind its own
 * demand boundary instead of stalling the bundle. */
export function createBrowserWorkbenchPorts(): V4RuntimePorts {
  return {
    /* The bearer rides every v2 request the moment the visitor is signed in:
     * auth status, deferred claim and saved-route writes all fail closed at
     * the edge without it — the gateway cannot invent the credential. */
    workbench: createEdgeHttpWorkbenchGateway({ headers: () => authHeaders() }),
    guestStore: createIndexedDbGuestStore(),
    mapSurface: lazyMapSurface(),
    shareExport: createBrowserShareExportAdapter(),
    geo: BrowserGeoAdapter,
  };
}

let sessionCounter = 0;

/** One fresh workbench session identity: stable for the mount, never a
 * guessable server id — the server owns the canonical session id. */
export function nextWorkbenchSessionId(): string {
  sessionCounter += 1;
  return `workbench-${String(sessionCounter)}`;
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
