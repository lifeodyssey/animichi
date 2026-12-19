import type { Env } from "../env.ts";
import {
  AUTHORIZATION_HEADER, CATALOG_ITINERARY_PATH, REQUEST_ID_HEADER, USER_IDENTITY_HEADER, USER_TYPE_HEADER,
} from "@animichi/contract/internal-binding";
import type { RoutePlanningInput } from "@animichi/contract/route-planning";
import { cacheWrite, type CacheWriteContext } from "../proxy/cache-write.ts";
import { currentRequestId } from "./request-id.ts";
import { TIMED_PUBLIC_CATALOG_PATH } from "./server-timing.ts";

const PUBLIC_CATALOG_HEADERS = ["Accept"] as const;
const UNCACHEABLE_DIRECTIVES = new Set(["no-store", "no-cache", "private"]);
const REQUEST_BYPASS_DIRECTIVES = new Set(["no-store", "no-cache"]);
const ALLOWED_VARY_TOKENS = new Set(["accept-encoding"]);

/** Rebuild anonymous catalog headers from a minimal, non-sensitive allowlist,
 * plus this request's ID. */
function publicCatalogHeaders(request: Request): Headers {
  const headers = new Headers();
  for (const name of PUBLIC_CATALOG_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  applyRequestId(headers);
  return headers;
}

/** Send this request's ID with the forward: the service logs the gateway's ID. */
function applyRequestId(headers: Headers): void {
  const requestId = currentRequestId();
  if (requestId !== undefined) headers.set(REQUEST_ID_HEADER, requestId);
}

/** The method a service is asked with. A HEAD is its GET without the body
 * (RFC 9110 §9.3.2), and both services dispatch through oRPC, whose router has
 * no HEAD route, so a HEAD forwarded as itself would be their 404. The service
 * answers the GET, and the router drops that body for the HEAD (`router.ts`). */
function forwardedMethod(request: Request): string {
  return request.method === "HEAD" ? "GET" : request.method;
}

/** `caches.default` on workerd; `undefined` under plain Node test runners. */
function defaultEdgeCache(): Cache | undefined {
  return typeof caches === "undefined" ? undefined : caches.default;
}

/** Header-free GET cache key so per-user auth/cookies never leak into the cache. */
function publicCatalogCacheKey(request: Request): Request {
  return new Request(request.url, { method: "GET" });
}

function parseDirective(raw: string): [string, string | null] | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const eq = trimmed.indexOf("=");
  const key = (eq === -1 ? trimmed : trimmed.slice(0, eq)).trim().toLowerCase();
  return [key, eq === -1 ? null : trimmed.slice(eq + 1).trim()];
}

function parseCacheControlDirectives(header: string): Map<string, string | null> {
  const directives = new Map<string, string | null>();
  for (const raw of header.split(",")) {
    const entry = parseDirective(raw);
    if (entry) directives.set(entry[0], entry[1]);
  }
  return directives;
}

function positiveSeconds(value: string | null | undefined): boolean {
  if (!value) return false;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0;
}

function hasUnsupportedVary(headers: Headers): boolean {
  const vary = headers.get("Vary");
  if (!vary) return false;
  return vary.split(",").some((token) => {
    const name = token.trim().toLowerCase();
    return name.length > 0 && !ALLOWED_VARY_TOKENS.has(name);
  });
}

function requestBypassesCache(request: Request): boolean {
  const header = request.headers.get("Cache-Control");
  if (!header) return false;
  const directives = parseCacheControlDirectives(header);
  for (const directive of REQUEST_BYPASS_DIRECTIVES) if (directives.has(directive)) return true;
  return false;
}

function isStagingTimedPopular(env: Env, request: Request): boolean {
  return env.APP_ENV === "staging" && new URL(request.url).pathname === TIMED_PUBLIC_CATALOG_PATH;
}

function edgeCacheFor(env: Env, request: Request): Cache | undefined {
  if (request.method !== "GET" || requestBypassesCache(request) || isStagingTimedPopular(env, request)) return undefined;
  return defaultEdgeCache();
}

/** Only 200 public GET responses with explicit shared/freshness directives and no
 * cookies or unsupported Vary headers are eligible for edge caching. */
function isCacheablePublicResponse(response: Response): boolean {
  if (response.status !== 200 || response.headers.has("Set-Cookie") || hasUnsupportedVary(response.headers)) return false;
  const cacheControl = response.headers.get("Cache-Control");
  if (!cacheControl) return false;
  const directives = parseCacheControlDirectives(cacheControl);
  for (const forbidden of UNCACHEABLE_DIRECTIVES) if (directives.has(forbidden)) return false;
  return directives.has("s-maxage") ? positiveSeconds(directives.get("s-maxage")) : positiveSeconds(directives.get("max-age"));
}

async function matchEdgeCache(cache: Cache, key: Request): Promise<Response | undefined> {
  try {
    return await cache.match(key);
  } catch {
    return undefined;
  }
}

function storeEdgeCache(cache: Cache, key: Request, response: Response, ctx?: CacheWriteContext): void {
  const write = cache.put(key, response.clone());
  if (ctx) cacheWrite(ctx, write, "edge_catalog_cache_write_failed");
  else void write.catch(() => undefined);
}

function forwardToCatalog(env: Env, request: Request): Promise<Response> {
  return env.CATALOG.fetch(new Request(request, { method: forwardedMethod(request), headers: publicCatalogHeaders(request) }));
}

/** Forward an allowlisted anonymous read to the private CATALOG binding,
 * caching safe, cacheable public GET responses in Cloudflare `caches.default`. */
export async function forwardPublicCatalog(env: Env, request: Request, ctx?: CacheWriteContext): Promise<Response> {
  const cache = edgeCacheFor(env, request);
  const cacheKey = cache ? publicCatalogCacheKey(request) : undefined;
  const cached = cache && cacheKey ? await matchEdgeCache(cache, cacheKey) : undefined;
  if (cached) return cached;
  const response = await forwardToCatalog(env, request);
  if (cache && cacheKey && isCacheablePublicResponse(response)) storeEdgeCache(cache, cacheKey, response, ctx);
  return response;
}

/** The worker-verified identity replaces the caller's own headers. */
function applyIdentity(headers: Headers, auth: { userId: string; userType: string }): void {
  headers.delete(AUTHORIZATION_HEADER);
  headers.set(USER_IDENTITY_HEADER, auth.userId);
  headers.set(USER_TYPE_HEADER, auth.userType);
}

/** Client-supplied identity headers, and a client's own request ID, are
 * anti-forgery: always stripped. */
function stripUntrustedHeaders(headers: Headers): void {
  headers.delete(AUTHORIZATION_HEADER);
  headers.delete(USER_IDENTITY_HEADER);
  headers.delete(USER_TYPE_HEADER);
  headers.delete(REQUEST_ID_HEADER);
  headers.delete("x-byok-endpoint");
  headers.delete("X-Anon-Id");
}

/**
 * Forward an authenticated /v1/users/* request to the USERS service binding.
 *
 * AUTH-2 #950: the edge verifies the Neon bearer itself (verifyNeonIdentity)
 * and the users service trusts only the worker-verified identity — this is the
 * internal boundary. `applyIdentity` strips `Authorization` and injects
 * `X-User-Id`/`X-User-Type`; `stripUntrustedHeaders` removes any forged
 * caller-supplied identity headers first, so a client can never name a user_id
 * the edge did not verify. Restoring raw bearer forwarding is the rollback
 * mutation pinned by entry-v1-routing.test.ts.
 *
 * #1605 removed the only forward that could reach an outside service: the
 * container forward, its cold-start retry and the container's `catalog.internal`
 * interception are gone, and the agent surface is served in process by the
 * native tier (`gateway/agent-tier-route.ts`). What is left in this module is
 * this forward and `forwardPublicCatalog`, both straight service-binding hops.
 */
export function forwardUsers(env: Env, request: Request, auth: { userId: string; userType: string }): Promise<Response> {
  const headers = new Headers(request.headers);
  stripUntrustedHeaders(headers);
  applyIdentity(headers, auth);
  applyRequestId(headers);
  return env.USERS.fetch(new Request(request, { method: forwardedMethod(request), headers }));
}

/** The one private catalog procedure the edge opens to a verified account: the
 * already-validated plan, re-serialised, with a header set of the gateway's own
 * (no credential, cookie or caller header crosses) and this request's ID. */
export function forwardItinerary(env: Env, plan: RoutePlanningInput): Promise<Response> {
  const headers = new Headers({ "Content-Type": "application/json", Accept: "application/json" });
  applyRequestId(headers);
  return env.CATALOG.fetch(new Request(new URL(CATALOG_ITINERARY_PATH, "https://catalog.internal"), {
    method: "POST", headers, body: JSON.stringify(plan),
  }));
}
