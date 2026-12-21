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
import type { MapSurfacePort, V4RuntimePorts } from "../../platform/ports";

/* The map surface is a client-only post-mount subsystem: its adapter and
 * the pmtiles style descriptor load on first mount, never in the route
 * entry — SSR cannot mount a canvas, and the schematic preview fills the
 * pane while the surface attaches. A failed load degrades to the no-map
 * surface rather than breaking the whole workbench mount. */
async function browserMapSurface(): Promise<MapSurfacePort> {
  const [{ createMapLibreSurfaceAdapter }, { createMapStyle }] = await Promise.all([
    import("../../platform/map-surface/maplibre"),
    import("../../lib/map/map-style"),
  ]);
  return createMapLibreSurfaceAdapter({ style: createMapStyle("pmtiles") });
}

function fallbackMapSurface(): MapSurfacePort {
  return {
    mount: () => Promise.resolve(),
    unmount: () => undefined,
    status: () => "failed" as const,
    syncPoints: () => undefined,
    focus: () => undefined,
    fitBounds: () => undefined,
  };
}

/** The runtime port bundle for the browser: edge gateway, IndexedDB guest
 * store, the persistent MapLibre surface, the 9:16 share exporter and the
 * production geolocation adapter. */
export async function createBrowserWorkbenchPorts(): Promise<V4RuntimePorts> {
  const mapSurface = await browserMapSurface().catch(fallbackMapSurface);
  return {
    /* The bearer rides every v2 request the moment the visitor is signed in:
     * auth status, deferred claim and saved-route writes all fail closed at
     * the edge without it — the gateway cannot invent the credential. */
    workbench: createEdgeHttpWorkbenchGateway({ headers: () => authHeaders() }),
    guestStore: createIndexedDbGuestStore(),
    mapSurface,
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
  /* The auth client is a save-time subsystem: it loads with the first
   * magic-link request, not with the workbench entry — `@neondatabase/auth`
   * is heavy and an anonymous planner may never save. */
  const { sendMagicLink } = await import("../../lib/auth/neon-auth");
  const result = await sendMagicLink({ email, callbackURL });
  if (typeof result === "object") throw new Error(result.error);
}
