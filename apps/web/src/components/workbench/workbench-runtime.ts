/**
 * The production wiring facts of the `/chat` workbench: how the runtime
 * ports, the session identity and the magic-link seam are built in the
 * browser. Kept out of `routes/chat.tsx` so the route stays under its
 * 25-line composition budget, and injectable in `ChatWorkbenchRouteView` so
 * the behavior tests run the identical composition over in-memory ports.
 */

import { createItinerarySession, type ItinerarySessionDeps } from "../../features/itinerary-session/session";
import { BrowserGeoAdapter } from "../../platform/geo";
import { createIndexedDbGuestStore } from "../../platform/guest-store/indexeddb";
import { createMapLibreSurfaceAdapter } from "../../platform/map-surface/maplibre";
import { createBrowserShareExportAdapter } from "../../platform/share/browser";
import { createEdgeHttpWorkbenchGateway } from "../../platform/workbench/edge-http";
import type { V4RuntimePorts } from "../../platform/ports";
import { createMapStyle } from "../../lib/map/map-style";
import { sendMagicLink } from "../../lib/auth/neon-auth";

/** The runtime port bundle for the browser: edge gateway, IndexedDB guest
 * store, the persistent MapLibre surface, the 9:16 share exporter and the
 * production geolocation adapter. */
export function createBrowserWorkbenchPorts(): V4RuntimePorts {
  return {
    workbench: createEdgeHttpWorkbenchGateway(),
    guestStore: createIndexedDbGuestStore(),
    mapSurface: createMapLibreSurfaceAdapter({ style: createMapStyle("pmtiles") }),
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
  const result = await sendMagicLink({ email, callbackURL });
  if (typeof result === "object") throw new Error(result.error);
}
