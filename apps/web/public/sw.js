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
 * The walk shell is generic: `/walk/*` SSR renders the same app shell for
 * every route id (identity resolves client-side), so one cached copy serves
 * EVERY walk offline — a walker who reached `/walk/<id>` by client-side
 * navigation never fetched its document at all, and only the shared shell
 * saves their offline reload. Successful walk navigations therefore write
 * the response under both the request URL and the shared `WALK_SHELL_PATH`
 * key, offline fallbacks read the exact URL first and the shared key second,
 * and the app can warm the shared copy with a `WARM_WALK_SHELL` message.
 *
 * @typedef {{ type: string, url?: string }} WarmMessage
 * @typedef {{ request: Request, respondWith: (response: Promise<Response>) => void, waitUntil: (task: Promise<unknown>) => void }} SwEvent
 * @typedef {{ addEventListener: (type: string, listener: (event: SwEvent) => void) => void, skipWaiting: () => void, clients: { claim: () => Promise<void> }, caches: CacheStorage, fetch: (request: Request | string) => Promise<Response> }} SwScope
 */
const scope = /** @type {SwScope} */ (/** @type {unknown} */ (globalThis));

const CACHE_NAME = "anime-html-v1";
const WALK_SHELL_PATH = "/__walk-shell__";
const WARM_MESSAGE_TYPE = "WARM_WALK_SHELL";

/** @param {Request} request */
function isAppNavigation(request) {
  if (request.mode !== "navigate") return false;
  const pathname = new URL(request.url).pathname;
  return pathname.startsWith("/anime/") || pathname.startsWith("/walk/");
}

/** @param {Request} request */
function isWalkNavigation(request) {
  return new URL(request.url).pathname.startsWith("/walk/");
}

/** The shared generic shell key is same-origin with the request. @param {Request} request */
function walkShellUrl(request) {
  return new URL(WALK_SHELL_PATH, request.url).toString();
}

/**
 * @param {Cache} cache
 * @param {Request} request
 * @param {Response} response
 */
async function refreshCache(cache, request, response) {
  if (!response.ok) return response;
  await cache.put(request, response.clone());
  if (isWalkNavigation(request)) {
    await cache.put(walkShellUrl(request), response.clone());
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
  if (cached) return cached;
  if (isWalkNavigation(request)) {
    const shell = await cache.match(walkShellUrl(request));
    if (shell) return shell;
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

/**
 * A warm message carries the page's own URL: the SW fetches that walk's
 * document while online and stores it under the shared shell key, so a
 * visitor who arrived by client-side navigation still owns the shell before
 * the mountain takes the signal. The fetch passes through networkFirst, so
 * the URL itself is cached too.
 * @param {string} url
 */
async function warmWalkShell(url) {
  const cache = await scope.caches.open(CACHE_NAME);
  try {
    await refreshCache(cache, new Request(url), await scope.fetch(url));
  } catch {
    /* already offline when the warm fired: nothing was lost that existed. */
  }
}

/** @param {{ data?: WarmMessage }} event */
function onMessage(event) {
  const data = event.data;
  if (data?.type === WARM_MESSAGE_TYPE && typeof data.url === "string") {
    void warmWalkShell(data.url);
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

scope.addEventListener("message", onMessage);
