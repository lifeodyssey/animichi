import { createFileRoute } from "@tanstack/react-router";
import { useMemo } from "react";
import { createBrowserShareExportAdapter, createEdgeHttpWorkbenchGateway, createIndexedDbGuestStore, BrowserGeoAdapter } from "../../platform";
import { FieldWalkRouteView } from "../../components/field-walk/FieldWalkRouteView";
import { browserConnectivity, browserObjectUrls } from "../../components/field-walk/lib/walk-deps";
import type { WalkRouteDeps } from "../../components/field-walk/lib/walk-deps";
import { LocaleProvider, useLocale } from "../../i18n/LocaleProvider";

export const Route = createFileRoute("/walk/$id")({ component: WalkRoute });

/* The deps bundle is memoized per mount: the seams it assembles are
 * identity-stable for the controller's effect lifecycle, and the connectivity
 * seam attaches its window listeners only inside `subscribe` (B2), so no
 * render-time listener ever leaks. */
function useWalkDeps(): WalkRouteDeps {
  return useMemo(() => ({
    workbench: createEdgeHttpWorkbenchGateway(),
    guestStore: createIndexedDbGuestStore(),
    shareExport: createBrowserShareExportAdapter(),
    geo: BrowserGeoAdapter,
    connectivity: browserConnectivity(),
    objectUrls: browserObjectUrls(),
  }), []);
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
