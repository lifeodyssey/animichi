import { useQuery } from "@tanstack/react-query";
import type { SavedRoute } from "@animichi/contract";
import { users } from "../../api/orpc";
import { orderSavedRoutes } from "./lib/route-stage";

export interface MyRoutesState {
  readonly routes: readonly SavedRoute[];
  readonly isPending: boolean;
  readonly failed: boolean;
  readonly retry: () => void;
}

/**
 * The caller's saved routes, newest edit first, with the read's own states.
 * `retry: false` keeps a failure a state the home block renders — with a retry
 * the reader presses — instead of a silent background loop. The caller mounts
 * this only where the read belongs: a disabled query still fills the cache.
 */
export function useMyRoutes(): MyRoutesState {
  const query = useQuery({ ...users().listSavedRoutes.queryOptions(), retry: false });
  return {
    routes: orderSavedRoutes(query.data?.saved_routes ?? []),
    isPending: query.isPending,
    failed: query.isError,
    retry: () => { void query.refetch(); },
  };
}
