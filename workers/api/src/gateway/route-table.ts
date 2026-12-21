import { operationsFromContractRouter, usersContract, type ApiOperation } from "@animichi/contract";
import { AGENT_PATHS } from "@animichi/contract/agent-paths";
import { TURNSTILE_VERIFY_PATH } from "@animichi/contract/constants";
import { ROUTE_PLANNING_PATH } from "@animichi/contract/route-planning";
import { isPublicCatalogPath, PUBLIC_CATALOG_ROUTES, type PublicCatalogRoute } from "@animichi/contract/public-catalog";
import type { Env, WorkerExecutionContext } from "../env.ts";
import { SESSION_ADOPT_PATH } from "../identity/session-adopt.ts";
import { isDocsNameVariant } from "../proxy/image-proxy.ts";
import { itineraryResponse } from "./itinerary-route.ts";
import {
  v2AuthStatusResponse, v2GuestClaimResponse, v2OutboxSyncResponse, v2PlanResponse,
  v2RecognizeResponse, v2SessionMessageResponse, v2StreamResponse, v2SwapResponse,
} from "../v2/routes.ts";
import { agentTierResponse, sessionTierResponse } from "./agent-tier-route.ts";
import {
  DURABLE_ADOPT, DURABLE_BYOK, DURABLE_HIGH_COST, DURABLE_PLANNING, DURABLE_USER_MUTATION, NATIVE_AUTHENTICATED_READ, NATIVE_PUBLIC_READ, UNMANAGED_READ, type RatePolicy,
} from "./rate-policy.ts";
import type { RequestClass } from "./request-record.ts";
import { notFoundResponse } from "./responses.ts";
import type { EdgeSegmentTimer } from "./server-timing.ts";
import {
  adoptResponse, healthzResponse, imageResponse, publicCatalogResponse, tilesResponse, turnstileVerifyResponse, usersOptionsResponse,
  usersResponse, type GatewayDeps,
} from "./route-services.ts";

/**
 * Every route the gateway serves, declared once; Hono does the routing.
 * `router.ts` hands each entry to Hono as a framework route, and the same
 * entry names the rate cell its limiter call meters by, so routing and rate
 * classification read one table and cannot drift apart. A path no entry matches
 * is the shared 404 envelope.
 *
 * Hono runs every entry whose template matches, in this order, and the first
 * that claims the request answers it. A GET entry answers a HEAD too: Hono
 * dispatches a HEAD to the GET routes, and `router.ts` answers it with the GET
 * answer's status and headers and no body. A namespace passes on its bare name,
 * and `accepts` passes on a path the template matched but the route refuses. The
 * `/v1/*` fallback stays last.
 */

/** The methods an entry answers. A GET entry also answers HEAD, as its GET. */
export type RouteMethod = "GET" | "POST" | "DELETE" | "OPTIONS" | "ALL";

/** One request an entry answers, with everything its service reads. */
export interface RouteCall {
  readonly env: Env;
  readonly request: Request;
  readonly ctx: WorkerExecutionContext;
  readonly gates: GatewayDeps;
  readonly route: GatewayRoute;
  /** The path as the request spells it, escapes and all: what routing matched. */
  readonly path: string;
  /** Segment timer for staging's public popularity read; a no-op on every other route and env. */
  readonly timing: EdgeSegmentTimer;
}

export interface GatewayRoute {
  readonly method: RouteMethod;
  /** The path in the inventories' form (`path-template.ts`). */
  readonly template: string;
  /** What the request records call a request this entry answered. */
  readonly requestClass: RequestClass;
  /** The rate cell this entry's limiter call meters by (`rate-policy.ts`). */
  readonly rate: RatePolicy;
  /** False for a path the template matched that this entry still refuses. */
  readonly accepts?: (path: string) => boolean;
  readonly serve: (call: RouteCall) => Promise<Response>;
}

/** Require an entry's path to exist in the Agent inventory (CONTRACT-1 #938)
 * before it can match: an entry the inventory no longer carries — a route
 * retired by a later card — fails module load, so a retired path can never
 * silently stay served. */
function inventoryPath(path: string): string {
  if (AGENT_PATHS.some((entry) => entry.path === path)) return path;
  throw new Error(`route table entry "${path}" is not in the AGENT_PATHS inventory`);
}

function tierRoute(method: RouteMethod, path: string, rate: RatePolicy, serve: GatewayRoute["serve"]): GatewayRoute {
  return { method, template: inventoryPath(path), requestClass: "v1", rate, serve };
}

/** The native agent tier's routes (W1-7 #1256): always served by this Worker. */
export const AGENT_TIER_ROUTES: readonly GatewayRoute[] = [
  tierRoute("POST", "/v1/chat", DURABLE_HIGH_COST, (call) => agentTierResponse(call, { kind: "turn" })),
  tierRoute("POST", "/v1/byok/probe", DURABLE_BYOK, (call) => agentTierResponse(call, { kind: "probe" })),
  tierRoute("GET", "/v1/conversations", NATIVE_AUTHENTICATED_READ, (call) => agentTierResponse(call, { kind: "list" })),
  tierRoute("GET", "/v1/conversations/{session_id}/messages", NATIVE_AUTHENTICATED_READ, (call) => sessionTierResponse(call, "transcript")),
  tierRoute("GET", "/v1/conversations/{session_id}/stream", NATIVE_AUTHENTICATED_READ, (call) => sessionTierResponse(call, "stream")),
];

/** One read of the public catalog surface, which `@animichi/contract/public-catalog`
 * declares for this gateway and the catalog Worker alike (#1691). Its matcher is
 * the entry's `accepts`, so an id outside the declared grammar (`bangumi_id` is
 * digits) is no catalog read. */
function publicCatalogRoute(route: PublicCatalogRoute): GatewayRoute {
  return {
    method: "GET", template: route.template, requestClass: "public-catalog", rate: NATIVE_PUBLIC_READ,
    accepts: isPublicCatalogPath, serve: publicCatalogResponse,
  };
}

/** The legacy anonymous-session migration path deleted with AdoptSessions
 * (SESSION-2 #960). Kept as its own entry so no request can ever be forwarded to
 * a route that no longer exists, and so the records still name it. */
const SESSION_MIGRATE_PATH = "/v1/session/migrate";

/** The contract's `{id}` parameter is a `z.uuid()`: RFC 9562/4122 form,
 * including the nil and max UUIDs, and never an encoded or slash-bearing run. */
const UUID_SEGMENT = "(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}"
  + "|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)";

const USERS_PARAM_PATTERNS: Readonly<Record<string, string>> = { id: UUID_SEGMENT };

function literalSegment(segment: string): string {
  return segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function segmentPattern(segment: string): string {
  const param = /^\{([^}]+)\}$/.exec(segment);
  if (param === null) return literalSegment(segment);
  return `(?:${USERS_PARAM_PATTERNS[param[1] ?? ""] ?? "[^/]+"})`;
}

/** Whether a raw path is the users route's template, with its `{id}` segment valid. */
function usersPathAccepts(template: string): (path: string) => boolean {
  const source = template.split("/").map(segmentPattern).join("/");
  const matcher = new RegExp(`^${source}$`);
  return (path) => matcher.test(path);
}

function usersRouteMethod(method: string): RouteMethod {
  if (method === "GET" || method === "POST" || method === "DELETE") return method;
  throw new Error(`users contract declares an unsupported route method: ${method}`);
}

/** One users contract operation, forwarded by the edge with the same method and template. */
function usersRoute(operation: ApiOperation): GatewayRoute {
  const method = usersRouteMethod(operation.method);
  return {
    method,
    template: operation.path,
    requestClass: "users",
    rate: method === "GET" ? NATIVE_AUTHENTICATED_READ : DURABLE_USER_MUTATION,
    accepts: usersPathAccepts(operation.path),
    serve: usersResponse,
  };
}

function usersOptionsRoute(template: string): GatewayRoute {
  return {
    method: "OPTIONS",
    template,
    requestClass: "users",
    rate: UNMANAGED_READ,
    accepts: usersPathAccepts(template),
    serve: usersOptionsResponse,
  };
}

const USERS_OPERATIONS = operationsFromContractRouter(usersContract);
const USERS_TEMPLATES = [...new Set(USERS_OPERATIONS.map((operation) => operation.path))];

/** The users contract's exact routes, plus the gateway's OPTIONS answer per template. */
const USERS_ROUTES: readonly GatewayRoute[] = [
  ...USERS_OPERATIONS.map(usersRoute),
  ...USERS_TEMPLATES.map(usersOptionsRoute),
];

function notFound(): Promise<Response> {
  return Promise.resolve(notFoundResponse());
}

/** The image entry passes on a variant of the private docs namespace's name
 * (`/img/Docs/…`, `/img/%64ocs/…`), so the router answers it with its own 404,
 * for every method and ahead of the image boundary, as it answers a case
 * variant of any routed prefix (`/IMG/…`). */
function servesImagePath(path: string): boolean {
  return !isDocsNameVariant(path);
}

export const GATEWAY_ROUTES: readonly GatewayRoute[] = [
  { method: "GET", template: "/healthz", requestClass: "landing", rate: UNMANAGED_READ, serve: healthzResponse },
  { method: "ALL", template: "/tiles/*", requestClass: "landing", rate: UNMANAGED_READ, serve: tilesResponse },
  { method: "ALL", template: "/img/*", requestClass: "landing", rate: NATIVE_PUBLIC_READ, accepts: servesImagePath, serve: imageResponse },
  ...PUBLIC_CATALOG_ROUTES.map(publicCatalogRoute),
  { method: "ALL", template: SESSION_MIGRATE_PATH, requestClass: "retired", rate: UNMANAGED_READ, serve: notFound },
  ...USERS_ROUTES,
  { method: "ALL", template: SESSION_ADOPT_PATH, requestClass: "adopt", rate: DURABLE_ADOPT, serve: adoptResponse },
  { method: "ALL", template: TURNSTILE_VERIFY_PATH, requestClass: "v1", rate: NATIVE_AUTHENTICATED_READ, serve: turnstileVerifyResponse },
  { method: "POST", template: inventoryPath(ROUTE_PLANNING_PATH), requestClass: "v1", rate: DURABLE_PLANNING, serve: itineraryResponse },
  { method: "POST", template: "/v1/v2/itinerary/plan", requestClass: "v1", rate: DURABLE_PLANNING, serve: v2PlanResponse },
  { method: "POST", template: "/v1/v2/itinerary/swap", requestClass: "v1", rate: DURABLE_PLANNING, serve: v2SwapResponse },
  { method: "GET", template: "/v1/v2/sessions/{session_id}/stream", requestClass: "v1", rate: DURABLE_PLANNING, serve: v2StreamResponse },
  { method: "POST", template: "/v1/v2/sessions/{session_id}/stream", requestClass: "v1", rate: DURABLE_PLANNING, serve: v2StreamResponse },
  { method: "POST", template: "/v1/v2/sessions/{session_id}/messages", requestClass: "v1", rate: DURABLE_PLANNING, serve: v2SessionMessageResponse },
  { method: "POST", template: "/v1/v2/screenshots/recognize", requestClass: "v1", rate: DURABLE_PLANNING, serve: v2RecognizeResponse },
  { method: "POST", template: "/v1/v2/check-in-outbox/sync", requestClass: "v1", rate: DURABLE_PLANNING, serve: v2OutboxSyncResponse },
  { method: "GET", template: "/v1/v2/auth/status", requestClass: "v1", rate: DURABLE_PLANNING, serve: v2AuthStatusResponse },
  { method: "POST", template: "/v1/v2/guest/claim", requestClass: "v1", rate: DURABLE_PLANNING, serve: v2GuestClaimResponse },
  ...AGENT_TIER_ROUTES,
  // #1605: a `/v1` path nothing above serves — a method mismatch on a tier
  // route (`GET /v1/chat`) or a path no document advertises — is the shared
  // 404 without touching identity, the limiter, Turnstile or the budget latch:
  // a route that cannot be served must not spend a caller's challenge or a
  // bucket slot to say so.
  { method: "ALL", template: "/v1/*", requestClass: "v1", rate: UNMANAGED_READ, serve: notFound },
];
