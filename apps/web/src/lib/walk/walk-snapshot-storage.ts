/**
 * The walk offline-snapshot storage adapter — the one named owner of the
 * route-keyed `localStorage` persistence the `/walk/$id` mountain-reload
 * reads: once a saved route loads online, its ordered stops are persisted
 * here so an offline refresh still shows exactly that route's stops.
 * Registered in the state-ownership gate's STORAGE_ADAPTERS allowlist
 * (`tests/unit/state-ownership/gate-policy.ts`); all storage access for the
 * walk lives in this module, nowhere else.
 */

const SNAPSHOT_PREFIX = "animichi.walk.snapshot.v1:";

function browserLocalStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** Read one route's persisted offline snapshot, undefined when absent. */
export function readWalkSnapshot(routeId: string): string | undefined {
  return browserLocalStorage()?.getItem(SNAPSHOT_PREFIX + routeId) ?? undefined;
}

/** Persist one route's cluster snapshot for the mountain offline reload. */
export function writeWalkSnapshot(routeId: string, clustersJson: string): void {
  browserLocalStorage()?.setItem(SNAPSHOT_PREFIX + routeId, clustersJson);
}
