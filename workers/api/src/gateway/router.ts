import type { Context, Hono, MiddlewareHandler } from "hono";
import type { Env } from "../env.ts";
import { honoPath, withinTemplate } from "./path-template.ts";
import { gatewayFailure, recorded, type RequestClass } from "./request-record.ts";
import { withRequestId } from "./request-id.ts";
import { notFoundResponse, propagateRateLimitMarker } from "./responses.ts";
import { GATEWAY_ROUTES, type GatewayRoute, type RouteCall } from "./route-table.ts";
import type { GatewayDeps } from "./route-services.ts";
import {
  edgeSegmentTimer, popularServerTiming, TIMED_PUBLIC_CATALOG_PATH, type EdgeTimingRecorder,
} from "./server-timing.ts";

/**
 * The gateway on Hono's router: each entry of `route-table.ts` is a framework
 * route, and Hono's `notFound` and `onError` answer what no entry
 * serves and what one throws, both in the shared JSON envelope rather than
 * Hono's plain-text defaults.
 *
 * Around each entry's service, in the order the gateway has always had: the
 * entry record, the service itself, and the completion record. A HEAD goes
 * through all of it on the GET entry it matches, and leaves with no body
 * (`headAnswer`).
 */

export interface GatewayEnv {
  Bindings: Env;
  Variables: { requestClass?: RequestClass; edgeTiming?: EdgeTimingRecorder };
}

export type GatewayApp = Hono<GatewayEnv>;
type GatewayContext = Context<GatewayEnv>;

/** The path routing matches: the pathname as the request spells it. Hono's
 * default `getPath` decodes it first (`decodeURI`), which would serve
 * `/v1/%63hat` as `/v1/chat`; the gateway has always matched the raw path. */
export function routingPath(request: Request): string {
  return new URL(request.url).pathname;
}

export function routeGateway(app: GatewayApp, gates: GatewayDeps): void {
  app.use(TIMED_PUBLIC_CATALOG_PATH, popularServerTiming);
  app.use("*", headAnswer);
  for (const route of GATEWAY_ROUTES) app.on(route.method, honoPath(route.template), routeHandler(route, gates));
  app.notFound((c) => answered(c, "not-found", () => Promise.resolve(notFoundResponse())));
  app.onError((error, c) => gatewayFailure(error, c.get("requestClass") ?? "not-found"));
}

/** Hono dispatches a HEAD to the GET routes and answers it with the GET's
 * answer less its body (`new Response(null, …)` in its own dispatch), so a GET
 * entry serves a HEAD through the same gates and charges as its GET. Hono does
 * not release the body it drops, though, and a forward or a stream the GET
 * opened would wait for the runtime to reclaim it. So the HEAD's answer loses
 * its body here, and the body it discards is cancelled off the response path;
 * a cancel that fails is recorded, never fatal. */
const headAnswer: MiddlewareHandler<GatewayEnv> = async (c, next) => {
  await next();
  const discarded = c.res.body;
  if (c.req.method !== "HEAD" || discarded === null) return;
  const stripped = new Response(null, c.res);
  propagateRateLimitMarker(c.res, stripped);
  c.res = stripped;
  c.executionCtx.waitUntil(discarded.cancel().catch(recordFailedCancel));
};

function recordFailedCancel(error: unknown): void {
  const name = error instanceof Error ? error.name : "unknown";
  console.warn(JSON.stringify(withRequestId({ event: "edge_head_body_cancel_failed", error: name })));
}

/** An entry answers a request it claims; one it passes on goes to the next
 * entry Hono matched, or to `notFound`, as if this entry never matched. */
function routeHandler(route: GatewayRoute, gates: GatewayDeps): MiddlewareHandler<GatewayEnv> {
  return async (c, next) => {
    if (claims(route, c)) return answered(c, route.requestClass, () => route.serve(routeCall(c, gates, route)));
    await next();
  };
}

/** `/x/*` also matches the bare `/x`, which was never this gateway's route, so
 * the entry passes it on, as it does a path its `accepts` refuses. */
function claims(route: GatewayRoute, c: GatewayContext): boolean {
  if (!withinTemplate(route.template, c.req.path)) return false;
  return route.accepts?.(c.req.path) ?? true;
}

function answered(
  c: GatewayContext, requestClass: RequestClass, serve: () => Promise<Response>,
): Promise<Response> {
  c.set("requestClass", requestClass);
  return recorded(requestClass, c.req.raw, serve);
}

function routeCall(c: GatewayContext, gates: GatewayDeps, route: GatewayRoute): RouteCall {
  return { env: c.env, request: c.req.raw, ctx: c.executionCtx, gates, route, path: c.req.path, timing: edgeSegmentTimer(c.get("edgeTiming")) };
}
