import { createORPCClient } from "@orpc/client";
import type { ClientOptions } from "@orpc/client";
import { createServerOnlyFn } from "@tanstack/react-start";
import { OpenAPILink, type OpenAPILinkOptions } from "@orpc/openapi-client/fetch";
import type { JsonifiedClient } from "@orpc/openapi-client";
import type { ContractRouterClient } from "@orpc/contract";
import {
  type CatalogContract,
  type RoutePlanningContract,
  type UsersContract,
  catalogContract,
  routePlanningContract,
  usersContract,
} from "@animichi/contract";
import { checkCatalogResponse, isCatalogRead, validateCatalogRead } from "./catalog-read-response";
import { serverCatalogFetch } from "./catalog-fetch.server";
import type { ApiClientContext } from "./context";

export type CatalogClient = JsonifiedClient<ContractRouterClient<CatalogContract, ApiClientContext>>;
export type RoutePlanningClient = JsonifiedClient<ContractRouterClient<RoutePlanningContract, ApiClientContext>>;
export type UsersClient = JsonifiedClient<ContractRouterClient<UsersContract, ApiClientContext>>;

type HeaderSource =
  | Readonly<Record<string, string>>
  | (() => Promise<Readonly<Record<string, string>>>);

interface ClientFactoryOptions {
  readonly url: string;
  readonly headers?: HeaderSource;
}

async function resolveBaseHeaders(source: HeaderSource | undefined): Promise<Record<string, string>> {
  if (!source) return {};
  return typeof source === "function" ? { ...(await source()) } : { ...source };
}

async function mergeHeaders(
  base: HeaderSource | undefined,
  context: ApiClientContext | undefined,
): Promise<Record<string, string>> {
  return { ...(await resolveBaseHeaders(base)), ...context?.headers };
}

type CatalogFetch = (request: Request) => Promise<Response>;

const ssrCatalogFetch = createServerOnlyFn((injected?: CatalogFetch) => serverCatalogFetch(injected));

async function fetchCatalogRead(read: CatalogFetch, request: Request) {
  try {
    return checkCatalogResponse(await read(request));
  } catch {
    // Only a decoded HTTP response can establish a business error.
    throw new Error("Catalog transport failed");
  }
}

function catalogTransport(injected?: CatalogFetch): OpenAPILinkOptions<ApiClientContext>["fetch"] {
  const browserRead: CatalogFetch = (request) => fetch(request, { redirect: "manual" });
  const read = typeof window === "undefined" ? ssrCatalogFetch(injected) : injected ?? browserRead;
  return (request, init, _, [name]) => isCatalogRead(name)
    ? fetchCatalogRead(read, request)
    : fetch(request, init);
}

export function createCatalogClient(config: ClientFactoryOptions & { fetch?: CatalogFetch }): CatalogClient {
  const link = new OpenAPILink<ApiClientContext>(catalogContract, {
    url: (_, [name]) => isCatalogRead(name) && typeof window !== "undefined" ? window.location.origin : config.url,
    interceptors: [validateCatalogRead],
    fetch: catalogTransport(config.fetch),
    headers: (options, [name]) => isCatalogRead(name) ? {} : mergeHeaders(config.headers, options.context),
  });
  return createORPCClient<CatalogClient>(link);
}

export function createUsersClient(config: ClientFactoryOptions): UsersClient {
  const link = new OpenAPILink<ApiClientContext>(usersContract, {
    url: config.url,
    headers: (options: ClientOptions<ApiClientContext>) => mergeHeaders(config.headers, options.context),
  });
  return createORPCClient<UsersClient>(link);
}

/** The signed-in itinerary door on the gateway (`POST /v1/itinerary`). */
export function createRoutePlanningClient(config: ClientFactoryOptions): RoutePlanningClient {
  const link = new OpenAPILink<ApiClientContext>(routePlanningContract, {
    url: config.url,
    headers: (options: ClientOptions<ApiClientContext>) => mergeHeaders(config.headers, options.context),
  });
  return createORPCClient<RoutePlanningClient>(link);
}
