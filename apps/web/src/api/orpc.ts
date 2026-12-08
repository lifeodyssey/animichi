import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import { authHeaders } from "../lib/auth/auth-session";
import {
  type CatalogClient,
  type RoutePlanningClient,
  type UsersClient,
  createCatalogClient,
  createRoutePlanningClient,
  createUsersClient,
} from "./clients";
import { currentAgentBaseUrl, currentApiConfig } from "./config";

/** TanStack Query utils for the catalog service, keyed under `["catalog"]`. */
export function createCatalogUtils(client: CatalogClient) {
  return createTanstackQueryUtils(client, { path: ["catalog"] });
}

/** TanStack Query utils for the users service, keyed under `["users"]`. */
export function createUsersUtils(client: UsersClient) {
  return createTanstackQueryUtils(client, { path: ["users"] });
}

/** TanStack Query utils for the signed-in itinerary door, keyed under `["routePlanning"]`. */
export function createRoutePlanningUtils(client: RoutePlanningClient) {
  return createTanstackQueryUtils(client, { path: ["routePlanning"] });
}

export type CatalogUtils = ReturnType<typeof createCatalogUtils>;
export type UsersUtils = ReturnType<typeof createUsersUtils>;
export type RoutePlanningUtils = ReturnType<typeof createRoutePlanningUtils>;

let cachedCatalog: CatalogUtils | undefined;
let cachedUsers: UsersUtils | undefined;
let cachedRoutePlanning: RoutePlanningUtils | undefined;

/** Memoization is browser-only: SSR resolves the origin per request, and a
 * module-global would freeze whichever accepted host served the first one. */
function isBrowser(): boolean {
  return typeof window !== "undefined";
}

function buildCatalogUtils(): CatalogUtils {
  return createCatalogUtils(createCatalogClient({ url: currentApiConfig().catalogUrl }));
}

/** The users service is authenticated by default: every request carries the
 * current session's Bearer token (or none, anonymously) via `authHeaders`. */
function buildUsersUtils(): UsersUtils {
  return createUsersUtils(createUsersClient({ url: currentApiConfig().usersUrl, headers: authHeaders }));
}

/** Planning is a signed-in surface like users: every request carries the
 * current session's Bearer token, and the gateway refuses one without it. */
function buildRoutePlanningUtils(): RoutePlanningUtils {
  return createRoutePlanningUtils(createRoutePlanningClient({ url: currentAgentBaseUrl(), headers: authHeaders }));
}

/** Catalog utils: fresh per SSR request, lazily memoized in the browser. */
export function catalog(): CatalogUtils {
  if (!isBrowser()) return buildCatalogUtils();
  cachedCatalog ??= buildCatalogUtils();
  return cachedCatalog;
}

/** Users utils: fresh per SSR request, lazily memoized in the browser. */
export function users(): UsersUtils {
  if (!isBrowser()) return buildUsersUtils();
  cachedUsers ??= buildUsersUtils();
  return cachedUsers;
}

/** Route-planning utils: fresh per SSR request, lazily memoized in the browser. */
export function routePlanning(): RoutePlanningUtils {
  if (!isBrowser()) return buildRoutePlanningUtils();
  cachedRoutePlanning ??= buildRoutePlanningUtils();
  return cachedRoutePlanning;
}
