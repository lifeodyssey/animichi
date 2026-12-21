import { createFileRoute } from "@tanstack/react-router";
import { useMemo } from "react";
import { createBrowserShareExportAdapter, createEdgeHttpWorkbenchGateway, createIndexedDbGuestStore, BrowserGeoAdapter } from "../../platform";
import { FieldWalkRouteView } from "../../components/field-walk/FieldWalkRouteView";
import { browserConnectivity, browserObjectUrls } from "../../components/field-walk/lib/walk-deps";
import type { WalkRouteDeps } from "../../components/field-walk/lib/walk-deps";
import { browserWalkSnapshotStore, createWalkRouteLoader } from "../../components/field-walk/lib/walk-route-loader";
import { liveRouteDetailPort } from "../../lib/walk/walk-route-clients";
import { walkAuthHeaders } from "../../lib/walk/walk-auth-headers";
import { LocaleProvider, useLocale } from "../../i18n/LocaleProvider";
import { useRegisterDirectorySw, useWarmWalkShell } from "../../features/bangumi-directory/register-sw";

export const Route = createFileRoute("/walk/$id")({ component: WalkRoute });

/* The loader is module-scoped: stateless over the live read port and the
 * browser snapshot store, one instance serves every mount. */
const LOAD_ROUTE = createWalkRouteLoader(liveRouteDetailPort, browserWalkSnapshotStore());

function walkStorageDeps(): Pick<WalkRouteDeps, "workbench" | "guestStore" | "shareExport"> {
  return { workbench: createEdgeHttpWorkbenchGateway({ headers: walkAuthHeaders }), guestStore: createIndexedDbGuestStore(), shareExport: createBrowserShareExportAdapter() };
}

function assembleWalkDeps(): WalkRouteDeps {
  return { ...walkStorageDeps(), geo: BrowserGeoAdapter, connectivity: browserConnectivity(), objectUrls: browserObjectUrls(), loadRoute: LOAD_ROUTE };
}

function useWalkDeps(): WalkRouteDeps {
  return useMemo(assembleWalkDeps, []);
}

function WalkRouteContent() {
  const { id } = Route.useParams();
  const locale = useLocale();
  /* The warm path derives from the route param, never `globalThis.location`:
   * the render must survive the Worker where no location object exists, and
   * the param IS the walk's own canonical path. */
  useWarmWalkShell(`/walk/${encodeURIComponent(id)}`);
  return <FieldWalkRouteView routeId={id} deps={useWalkDeps()} locale={locale} />;
}

/* The walk route carries its own LocaleProvider the way `settings.tsx`
 * does — the field copy follows the walker's chosen language instead of a
 * hardcoded "ja". */
function WalkRoute() {
  /* The same network-first worker the directory registers — one registration
   * per origin, and `/walk/*` navigations need its offline shell. The warm
   * covers the client-side-navigation visit the document fetch never saw. */
  useRegisterDirectorySw();
  return <LocaleProvider><WalkRouteContent /></LocaleProvider>;
}
