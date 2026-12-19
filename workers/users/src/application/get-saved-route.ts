import type { GetSavedRouteInput, SavedRoute } from "@animichi/contract";
import { savedRouteNotFound, savedRouteNotOwned } from "../lib/errors";

/** Outcome of one owner-scoped saved-route read, classified without exposing the owner. */
export type GetOwnedOutcome =
  | { readonly kind: "found"; readonly route: SavedRoute }
  | { readonly kind: "missing" }
  | { readonly kind: "not_owned" };

/** The one outbound capability GetSavedRoute needs from the Neon store. */
export interface SingleSavedRouteReader {
  getOwned(userId: string, id: string): Promise<GetOwnedOutcome>;
}

/** Read one owned saved route by id. The action owns the ownership mapping
 * and the stable SAVED_ROUTE_* errors; the reader owns the SQL. */
export async function getSavedRoute(
  reader: SingleSavedRouteReader,
  userId: string,
  input: GetSavedRouteInput,
): Promise<SavedRoute> {
  const outcome = await reader.getOwned(userId, input.id);
  if (outcome.kind === "found") return outcome.route;
  if (outcome.kind === "missing") throw savedRouteNotFound(input.id);
  throw savedRouteNotOwned(input.id);
}
