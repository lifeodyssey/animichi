import { createFileRoute } from "@tanstack/react-router";
import { useMemo } from "react";
import { createBrowserShareExportAdapter, createEdgeHttpWorkbenchGateway, createIndexedDbGuestStore, BrowserGeoAdapter } from "../../platform";
import { FieldWalkRouteView } from "../../components/field-walk/FieldWalkRouteView";
import { browserConnectivity, browserObjectUrls } from "../../components/field-walk/lib/walk-deps";
import type { WalkRouteDeps } from "../../components/field-walk/lib/walk-deps";
import { browserWalkSnapshotStore, createWalkRouteLoader } from "../../components/field-walk/lib/walk-route-loader";
import { liveRouteDetailPort } from "../../features/route-detail/load-route-detail";
import { LocaleProvider, useLocale } from "../../i18n/LocaleProvider";

export const Route = createFileRoute("/walk/$id")({ component: WalkRoute });

/* The loader is module-scoped: stateless over the live read port and the
 * browser snapshot store, one instance serves every mount. */
const LOAD_ROUTE = createWalkRouteLoader(liveRouteDetailPort, browserWalkSnapshotStore());

function walkStorageDeps(): Pick<WalkRouteDeps, "workbench" | "guestStore" | "shareExport"> {
  return { workbench: createEdgeHttpWorkbenchGateway(), guestStore: createIndexedDbGuestStore(), shareExport: createBrowserShareExportAdapter() };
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
  return <FieldWalkRouteView routeId={id} deps={useWalkDeps()} locale={locale} />;
}

/* The walk route carries its own LocaleProvider the way `settings.tsx`
 * does — the field copy follows the walker's chosen language instead of a
 * hardcoded "ja". */
function WalkRoute() {
  return <LocaleProvider><WalkRouteContent /></LocaleProvider>;
}
