/**
 * `planGuestItineraryV2` — the v2 guest Itinerary use case. Loads the requested
 * Points through `PointsForRoutePort` and delegates the whole bounded planning
 * contract (15m co-location, 6-stop curation, ≤3 swap candidates, ≤50 Points,
 * transit/walk split) to `CatalogItineraryPlanner`.
 */

import type { GuestItineraryRequest, ItineraryDraftPart } from "@animichi/contract";
import type { CatalogItineraryPlanner } from "../domain/itinerary/catalog-itinerary-planner";
import { CatalogItineraryPlanner as Planner } from "../domain/itinerary/catalog-itinerary-planner";
import type { PointsForRoutePort } from "./plan-itinerary";

/** Explicit v2 guest planning outcome: a draft or a typed no-known-points refusal. */
export type GuestItineraryV2Outcome =
  | { readonly kind: "planned"; readonly draft: ItineraryDraftPart }
  | { readonly kind: "no_known_points"; readonly missingPointIds: readonly string[] };

/** Optional collaborators: inject a fixed draft id and/or planner for determinism. */
export interface GuestItineraryV2Options {
  readonly draftId: string;
  readonly planner?: CatalogItineraryPlanner;
}

/** Plan one v2 guest Itinerary draft for `request`. */
export async function planGuestItineraryV2(
  port: PointsForRoutePort,
  request: GuestItineraryRequest,
  options: GuestItineraryV2Options,
): Promise<GuestItineraryV2Outcome> {
  const points = await port.loadPoints(request.pointIds);
  const planner = options.planner ?? new Planner();
  return planner.plan({
    draftId: options.draftId,
    points,
    pointIds: request.pointIds,
    origin: request.origin,
    pacing: request.pacing,
  });
}
