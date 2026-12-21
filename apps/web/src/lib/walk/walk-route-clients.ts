/**
 * The walk's live saved-route wire composition — the one place the `/walk/$id`
 * loader binds its pure read journey to the Users and Route-Planning
 * clients. Lives in `lib/` (the transport-lawful base layer): UI files may
 * never import `api/orpc` directly under the state-ownership gate, so the
 * client binding belongs here while the journey's types and composition
 * stay in `components/field-walk/lib/load-route-detail.ts`.
 */

import type { Itinerary, SavedRoute } from "@animichi/contract";
import { routePlanning, users } from "../../api/orpc";
import type { WalkRouteReadPort } from "../../components/field-walk/lib/load-route-detail";

/** Live read port bound to the Users and RoutePlanning clients (test seams use a fake). */
export const liveRouteDetailPort: WalkRouteReadPort = {
  listOwned: async (): Promise<{ readonly saved_routes: readonly SavedRoute[] }> => users().listSavedRoutes.call(),
  planItinerary: async (pointIds: readonly string[]): Promise<Itinerary> => routePlanning().planItinerary.call({ point_ids: [...pointIds] }),
};
