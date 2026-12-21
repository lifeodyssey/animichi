import { createFileRoute } from "@tanstack/react-router";
import { createBrowserShareExportAdapter, createEdgeHttpWorkbenchGateway, createIndexedDbGuestStore, BrowserGeoAdapter } from "../../platform";
import { FieldWalkRouteView } from "../../components/field-walk/FieldWalkRouteView";
import { browserConnectivity, browserObjectUrls } from "../../components/field-walk/lib/walk-deps";
import type { WalkRouteDeps } from "../../components/field-walk/lib/walk-deps";

export const Route = createFileRoute("/walk/$id")({ component: WalkRoute });

function walkDeps(): WalkRouteDeps {
  return {
    workbench: createEdgeHttpWorkbenchGateway(),
    guestStore: createIndexedDbGuestStore(),
    shareExport: createBrowserShareExportAdapter(),
    geo: BrowserGeoAdapter,
    connectivity: browserConnectivity(),
    objectUrls: browserObjectUrls(),
  };
}

function WalkRoute() {
  const { id } = Route.useParams();
  return <FieldWalkRouteView routeId={id} deps={walkDeps()} />;
}
