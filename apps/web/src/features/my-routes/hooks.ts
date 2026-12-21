import { useQuery } from "@tanstack/react-query";
import type { ListSavedRoutesResult, SavedRoute } from "@animichi/contract";
import { users } from "../../api/orpc";
import { orderSavedRoutes } from "./lib/route-stage";
import { SAVED_ROUTES_READ_DEADLINE_MS, readUnderDeadline } from "./lib/read-deadline";

export interface MyRoutesState {
  readonly routes: readonly SavedRoute[];
  readonly isPending: boolean;
  readonly failed: boolean;
  readonly retry: () => void;
}

/** The one read, under this visit's deadline: a users service that never
 * answers ends as `ReadDeadlineExceeded`, which the query reports as its error
 * and the block renders as the retry (see `read-deadline.ts`). The query's own
 * signal is passed through, so an unmount or refetch stops the read instead of
 * outliving the page that asked. */
function readSavedRoutes(signal: AbortSignal): Promise<ListSavedRoutesResult> {
  return readUnderDeadline((attempt) => users().listSavedRoutes.call(undefined, { signal: attempt }), SAVED_ROUTES_READ_DEADLINE_MS, signal);
}

/** The procedure's own query options, with only the query function replaced:
 * the key must stay the one oRPC builds (`queryOptions().queryKey`, which
 * carries `type: "query"` — the bare `.key()` does not, and a key that misses
 * it hydrates nothing), so a saved route invalidating this procedure still
 * reaches this read and the server pass's cache entry is the one it fills. */
function savedRoutesQuery() {
  const options = users().listSavedRoutes.queryOptions();
  return { ...options, queryFn: ({ signal }: { signal: AbortSignal }) => readSavedRoutes(signal), retry: false };
}

/**
 * The caller's saved routes, newest edit first, with the read's own states.
 * `retry: false` keeps a failure a state the home block renders — with a retry
 * the reader presses — instead of a silent background loop. The caller mounts
 * this only where the read belongs: a disabled query still fills the cache.
 * Pass `enabled: false` where the read must not fire at all — an anonymous
 * visitor has no Bearer token, so the request would be a guaranteed 401.
 */
export function useMyRoutes(enabled = true): MyRoutesState {
  const query = useQuery({ ...savedRoutesQuery(), enabled });
  return {
    isPending: query.isPending,
    failed: query.isError,
    routes: orderSavedRoutes(query.data?.saved_routes ?? []),
    retry: () => { void query.refetch(); },
  };
}
