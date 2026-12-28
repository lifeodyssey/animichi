import { isPublicCatalogPath, unexpectedPublicCatalogQueryParam } from "@animichi/contract/public-catalog";
import { getRequestHeader } from "@tanstack/react-start/server";

interface PublicEdge {
  fetch(request: Request): Promise<Response>;
}

function hasFetch(value: unknown): value is PublicEdge {
  return typeof value === "object" && value !== null && "fetch" in value && typeof value.fetch === "function";
}

function publicGet(request: Request, ip?: string): Request {
  const { pathname, search, searchParams } = new URL(request.url);
  if (request.method !== "GET" || !isPublicCatalogPath(pathname)) throw new Error("Invalid catalog path");
  if (unexpectedPublicCatalogQueryParam(pathname, [...searchParams.keys()])) throw new Error("Invalid catalog query");
  const headers = new Headers({ accept: "application/json" });
  if (ip) headers.set("CF-Connecting-IP", ip);
  return new Request(`https://public-edge.invalid${pathname}${search}`, { headers, redirect: "manual", signal: request.signal });
}

// Nitro's Cloudflare preset sets __env__ before handing the request to Start.
// Capture the binding per SSR client, never the incoming host or credentials.
function currentEdge(globals: Record<string, unknown> = globalThis) {
  const env = globals.__env__;
  if (typeof env !== "object" || env === null || !("PUBLIC_EDGE" in env)) return undefined;
  return hasFetch(env.PUBLIC_EDGE) ? env.PUBLIC_EDGE : undefined;
}

export function serverCatalogFetch(injected?: PublicEdge["fetch"]) {
  const edge = currentEdge();
  return async (request: Request) => {
    if (injected) return injected(publicGet(request));
    if (import.meta.env.DEV && __ANIMICHI_DEV_MOCK__) return fetch(request, { redirect: "manual" });
    if (!edge) throw new Error("Missing PUBLIC_EDGE");
    return edge.fetch(publicGet(request, getRequestHeader("CF-Connecting-IP")));
  };
}
