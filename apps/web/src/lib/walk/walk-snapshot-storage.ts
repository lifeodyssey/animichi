/**
 * The walk offline-snapshot storage adapter — the one named owner of the
 * route-keyed `localStorage` persistence the `/walk/$id` mountain-reload
 * reads: once a saved route loads online, its ordered stops are persisted
 * here so an offline refresh still shows exactly that route's stops.
 * Registered in the state-ownership gate's STORAGE_ADAPTERS allowlist
 * (`tests/unit/state-ownership/gate-policy.ts`); all storage access for the
 * walk lives in this module, nowhere else.
 *
 * Every layer is throw-safe: the accessor (privacy-mode getters), and the
 * methods themselves — `getItem`/`setItem` throw `SecurityError` on
 * locked-down browsers and `QuotaExceededError` when full. A storage
 * failure NEVER escapes into the walk: reads answer `undefined`, writes
 * vanish silently, so an online route load can never turn into an empty
 * walk because persistence was denied.
 */

const SNAPSHOT_PREFIX = "animichi.walk.snapshot.v1:";

function browserLocalStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** Read one route's persisted offline snapshot, undefined when absent or unreadable. */
export function readWalkSnapshot(routeId: string): string | undefined {
  const storage = browserLocalStorage();
  if (storage === undefined) return undefined;
  try {
    return storage.getItem(SNAPSHOT_PREFIX + routeId) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Evict one route's persisted snapshot — the access check owns this: once
 * the server authoritatively says this account does not own the route, the
 * cached stops must never answer another visitor of this browser again. */
export function removeWalkSnapshot(routeId: string): void {
  const storage = browserLocalStorage();
  if (storage === undefined) return;
  try {
    storage.removeItem(SNAPSHOT_PREFIX + routeId);
  } catch {
    /* security-mode denial: the same denial that makes reads answer
     * `undefined` already prevents any leak through this storage. */
  }
}

/** Persist one route's cluster snapshot for the mountain offline reload. */
export function writeWalkSnapshot(routeId: string, clustersJson: string): void {
  const storage = browserLocalStorage();
  if (storage === undefined) return;
  try {
    storage.setItem(SNAPSHOT_PREFIX + routeId, clustersJson);
  } catch {
    /* quota or security denial: the online load still succeeds, only the
     * offline-reload affordance is lost for this route. */
  }
}
