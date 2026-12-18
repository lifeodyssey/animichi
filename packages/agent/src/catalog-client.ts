import { catalogContract } from "@animichi/contract/contract";
import { createORPCClient, ORPCError } from "@orpc/client";
import { ClientRetryPlugin, type ClientRetryPluginContext } from "@orpc/client/plugins";
import type { ContractRouterClient } from "@orpc/contract";
import { RequestValidationPlugin, ResponseValidationPlugin } from "@orpc/contract/plugins";
import { OpenAPILink } from "@orpc/openapi-client/fetch";

/**
 * Anchors for the signal chain a delivered request follows: the link's request and the composed deadline.
 *
 * `AbortSignal.any` keeps its sources only weakly reachable, so a chain survives solely while something
 * holds it. The link drops its request once an attempt settles; a cancellation arriving during retry
 * backoff would then never reach the attempt already delivered, and the request would run on to its own
 * deadline. Anchoring the chain to the delivered request keeps it abortable for exactly as long as a
 * transport may still hold that request.
 */
const signalAnchors = new WeakMap<Request, [Request, AbortSignal]>();

/** Read-only catalog calls retry transient failures inside the caller's bounded deadline. */
export function createCatalogClient(fetch: (request: Request) => Promise<Response>) {
  const link = new OpenAPILink<ClientRetryPluginContext>(catalogContract, {
    url: "https://catalog.internal",
    fetch: (request, _init, _options, path) => fetchWithinDeadline(fetch, request, path[0]),
    plugins: [new RequestValidationPlugin(catalogContract), new ResponseValidationPlugin(catalogContract),
      new ClientRetryPlugin({ default: { retry: 1, shouldRetry: ({ error }) => transient(error) } })],
    interceptors: [(options) => options.next({ ...options, signal: catalogDeadline(options.path[0], options.signal) })],
  });
  return createORPCClient<ContractRouterClient<typeof catalogContract, ClientRetryPluginContext>>(link);
}

const READ_ATTEMPT_TIMEOUT_MS = 5_000;
const READ_DEADLINE_MS = 10_000;
// Only resolve can spend up to 20 seconds searching upstream. Allow five more for database work and transport.
const RESOLVE_DEADLINE_MS = 25_000;

function transient(error: unknown): boolean {
  return error instanceof DOMException && error.name === "TimeoutError"
    || error instanceof ORPCError && (error.status >= 500 || error.status === 408 || error.status === 429);
}

function catalogDeadline(operation: string | undefined, signal?: AbortSignal): AbortSignal {
  const deadline = AbortSignal.timeout(operation === "resolve" ? RESOLVE_DEADLINE_MS : READ_DEADLINE_MS);
  return signal ? AbortSignal.any([deadline, signal]) : deadline;
}

async function fetchWithinDeadline(fetch: (request: Request) => Promise<Response>, request: Request, operation: string | undefined) {
  const signal = operation === "resolve" ? request.signal : AbortSignal.any([request.signal, AbortSignal.timeout(READ_ATTEMPT_TIMEOUT_MS)]);
  signal.throwIfAborted();
  const bounded = new Request(request, { signal, redirect: "manual" });
  signalAnchors.set(bounded, [request, signal]);
  return forbidRedirects(await fetch(bounded));
}

async function forbidRedirects(response: Response) {
  if (response.status < 300 || response.status >= 400) return response;
  await response.body?.cancel();
  throw new Error("Catalog redirects are not permitted");
}
