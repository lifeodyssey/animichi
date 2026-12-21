/**
 * Service worker for /anime and /walk pages — network-first (spec X7 hard AC).
 *
 * A navigation to /anime/:id or /walk/:id always tries the network so the SW
 * never serves stale HTML; the cache is only a fallback for network failure
 * (offline). Only the generic navigation HTML enters the cache — never a
 * `/v1/*` or `/api/*` response and never any user data, so an offline reload
 * of a field walk boots the same shell the online one did and the walk's own
 * route-keyed snapshot (which lives in localStorage, not here) decides what
 * the walker sees. Standard Service Worker API, no libraries. Classic script
 * served from public/, typed via JSDoc for the type-aware lint gate.
 *
 * @typedef {{ request: Request, respondWith: (response: Promise<Response>) => void, waitUntil: (task: Promise<unknown>) => void }} SwEvent
 * @typedef {{ addEventListener: (type: string, listener: (event: SwEvent) => void) => void, skipWaiting: () => void, clients: { claim: () => Promise<void> }, caches: CacheStorage, fetch: (request: Request) => Promise<Response> }} SwScope
 */
const scope = /** @type {SwScope} */ (/** @type {unknown} */ (globalThis));

const CACHE_NAME = "anime-html-v1";

/** @param {Request} request */
function isAppNavigation(request) {
  if (request.mode !== "navigate") return false;
  const pathname = new URL(request.url).pathname;
  return pathname.startsWith("/anime/") || pathname.startsWith("/walk/");
}

/**
 * @param {Cache} cache
 * @param {Request} request
 * @param {Response} response
 */
async function refreshCache(cache, request, response) {
  if (response.ok) {
    await cache.put(request, response.clone());
  }
  return response;
}

/**
 * @param {Cache} cache
 * @param {Request} request
 * @param {unknown} error
 */
async function fallbackToCache(cache, request, error) {
  const cached = await cache.match(request);
  if (cached) {
    return cached;
  }
  throw error;
}

/** @param {Request} request */
async function networkFirst(request) {
  const cache = await scope.caches.open(CACHE_NAME);
  try {
    return await refreshCache(cache, request, await scope.fetch(request));
  } catch (error) {
    return await fallbackToCache(cache, request, error);
  }
}

scope.addEventListener("install", () => {
  scope.skipWaiting();
});

scope.addEventListener("activate", (event) => {
  event.waitUntil(scope.clients.claim());
});

scope.addEventListener("fetch", (event) => {
  if (isAppNavigation(event.request)) {
    event.respondWith(networkFirst(event.request));
  }
});
