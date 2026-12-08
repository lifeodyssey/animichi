/**
 * The signed-in itinerary door: `POST /v1/itinerary`.
 *
 * The catalog's own `planItinerary` procedure is private (no public door, spec
 * Appendix D); the edge gateway serves this path for a verified account and
 * forwards the validated request to it. The wire shape and the errors are the
 * catalog procedure's, so the route-detail page reads the same `Itinerary` and
 * typed errors it always did. What differs is the request: every dimension of it
 * is bounded here, because an unbounded `point_ids` is what the catalog would
 * otherwise be asked to load and cluster.
 *
 * The caps cover the largest saved route (`users-contract.ts`: 500 point ids of
 * at most 128 characters), so every saved route can be planned and nothing larger
 * can.
 */

import { oc } from "@orpc/contract";
import { z } from "zod";
import { pickCatalogErrors } from "./errors.js";
import { Itinerary, LatLng, Pacing } from "./models.js";

/** The path the edge serves; `AGENT_PATHS` carries the same string, import-free. */
export const ROUTE_PLANNING_PATH = "/v1/itinerary";
export const ROUTE_PLANNING_MAX_POINT_IDS = 500;
export const ROUTE_PLANNING_MAX_POINT_ID_CHARS = 128;
export const ROUTE_PLANNING_MAX_ORIGIN_CHARS = 200;
/** What the gateway reads of a request body before it refuses it: 256 KiB. The
 * largest valid request is 500 ids of 128 three-byte characters, about 190 KB. */
export const ROUTE_PLANNING_MAX_BODY_BYTES = 256 * 1024;

export const RoutePlanningInput = z.object({
  point_ids: z.array(z.string().max(ROUTE_PLANNING_MAX_POINT_ID_CHARS)).max(ROUTE_PLANNING_MAX_POINT_IDS),
  origin: z.union([LatLng, z.string().max(ROUTE_PLANNING_MAX_ORIGIN_CHARS)]).optional(),
  pacing: Pacing.optional(),
});
export type RoutePlanningInput = z.infer<typeof RoutePlanningInput>;

export const routePlanningContract = {
  planItinerary: oc
    .route({ method: "POST", path: ROUTE_PLANNING_PATH, summary: "Plan an ordered, timed itinerary over a saved route's points" })
    .input(RoutePlanningInput)
    .errors(pickCatalogErrors(["ROUTE_TOO_MANY_CLUSTERS", "ROUTE_TOO_MANY_POINTS"]))
    .output(Itinerary),
};

export type RoutePlanningContract = typeof routePlanningContract;
