import { createRouter } from "@tanstack/react-router";
import type { AnyRouter } from "@tanstack/react-router";
import { hydrate } from "@tanstack/react-query";
import type { DehydratedState, QueryClient } from "@tanstack/react-query";
import { routerWithQueryClient } from "@tanstack/react-router-with-query";
import { makeQueryClient } from "./api/query-client";
import { routeTree } from "./routeTree.gen";
import { currentCspNonce } from "./server/csp";

interface QueryDehydrated {
  readonly dehydratedQueryClient?: DehydratedState;
  readonly queryStream?: ReadableStream<DehydratedState>;
}

/**
 * Router options for one request.
 *
 * `ssr.nonce` is the per-response CSP nonce (#469): `cspMiddleware` mints it,
 * publishes the policy header from the same value, and passes it down the start
 * context, so the two cannot drift. It must be set at construction — the
 * framework reads it once, in `attachRouterServerSsrUtils`, to stamp every
 * inline script the document emits (the streaming barrier, the hydration
 * payload, the body scripts). Undefined means no policy is in play: the
 * browser, or the unit pool.
 */
function routerOptions(queryClient: QueryClient) {
  return {
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    defaultPreload: "intent" as const,
    ssr: { nonce: currentCspNonce() },
  };
}

function addDehydratedCompat(serverSsr: object): void {
  const ssr = serverSsr as { isDehydrated?: () => boolean };
  if (typeof ssr.isDehydrated === "function") return;
  Object.assign(ssr, { isDehydrated: () => true });
}

/**
 * `@tanstack/react-router-with-query@1.130.17` probes this method on the
 * server SSR utils, but router-core 1.171 no longer defines it; attach a
 * narrow compatibility method so SSR loaders with queries can stream.
 */
function installServerSsrCompat(router: AnyRouter): void {
  if (!router.isServer) return;
  router.serverSsrLifecycle = { onServerSsrAttach: [addDehydratedCompat] };
}

async function hydrateFromReader(
  queryClient: QueryClient,
  reader: ReadableStreamDefaultReader<DehydratedState>,
): Promise<void> {
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    hydrate(queryClient, value);
  }
}

async function hydrateDehydratedState(queryClient: QueryClient, dehydrated: unknown): Promise<void> {
  if (typeof dehydrated !== "object" || dehydrated === null) return;
  const data = dehydrated as QueryDehydrated;
  if (data.dehydratedQueryClient !== undefined) hydrate(queryClient, data.dehydratedQueryClient);
  const reader = data.queryStream?.getReader();
  if (reader !== undefined) await hydrateFromReader(queryClient, reader);
}

/**
 * The same package's client hydrate calls `hydrate(queryClient, undefined)`
 * on the terminal stream read; replace it with a done-aware reader so a
 * normal stream end does not throw or log a console error.
 */
function installClientHydrateCompat(router: AnyRouter, queryClient: QueryClient): void {
  if (router.isServer) return;
  const compatible = (dehydrated: unknown): Promise<void> => hydrateDehydratedState(queryClient, dehydrated);
  router.options.hydrate = compatible;
}

export function getRouter() {
  const queryClient = makeQueryClient();
  const router = routerWithQueryClient(createRouter(routerOptions(queryClient)), queryClient);
  installServerSsrCompat(router);
  installClientHydrateCompat(router, queryClient);
  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
