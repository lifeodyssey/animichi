import { withRequestId } from "./request-id.ts";
import { internalError, isEdgeRateLimited } from "./responses.ts";

/**
 * The gateway's request records (EDGE-1 #963, EG-06 #1343): one entry record
 * before a route serves anything, one completion record after, and one error
 * record when the serving threw. Each names the request by the class of the
 * route that answered it, and never by its path.
 */

/** What the records call a request: the class of the route that answered it. */
export type RequestClass = "landing" | "public-catalog" | "users" | "adopt" | "v1" | "retired" | "not-found";

/** Structured, credential-free request record (EDGE-1 #963): identity kind
 * (class), upstream status, duration and the request ID only — never a token,
 * trusted header, user identifier, path or payload. `rate_limit_triggered` is
 * true ONLY when the edge's own burst limiter produced this response — an
 * upstream's 429 (a quota verdict the gateway merely forwarded) never counts,
 * so the observability contract can tell the two apart instead of counting
 * every 429 as the edge's own enforcement. */
function observe(requestClass: RequestClass, status: number, startedMs: number, response: Response | null): void {
  console.warn(JSON.stringify(withRequestId({
    event: "edge_gateway_request",
    class: requestClass,
    status,
    duration_ms: Date.now() - startedMs,
    rate_limit_triggered: edgeRateLimited(response),
  })));
}

/** Whether this response is the edge's own typed rate-limit answer: the
 * unforgeable construction-site marker only `rateLimitedResponse` mints
 * (`responses.ts`), propagated across the gateway's own re-enveloping. Never
 * a body-shape guess — an upstream 429 echoing the same envelope is still not
 * the edge's enforcement — and synchronous, zero-clone, zero-allocation, so
 * the completion record never touches the client's body at all. */
export function edgeRateLimited(response: Response | null): boolean {
  return response !== null && isEdgeRateLimited(response);
}

/** Entry-side counterpart to `observe`, logged BEFORE the route serves: without
 * it a request whose response never lands (mid-flight cancel) leaves no trace at
 * all. Route class, method and request ID only — pathnames carry identifiers
 * (`/v1/conversations/{session_id}`), so they stay out of logs. */
function observeEntry(requestClass: RequestClass, request: Request): void {
  console.warn(JSON.stringify(withRequestId({
    event: "edge_gateway_request_start",
    class: requestClass,
    method: request.method,
  })));
}

/** Every request leaves a completion record, including one whose serving threw
 * (EG-06): a failure that is invisible in the request stream is the one failure
 * nobody can find. A throw is recorded as the status `gatewayFailure` will
 * answer with, then rethrown for `app.onError` to answer. */
async function observed(
  requestClass: RequestClass, startedMs: number, serve: () => Promise<Response>,
): Promise<Response> {
  let response: Response | null = null;
  try {
    response = await serve();
    return response;
  } finally {
    observe(requestClass, response?.status ?? GATEWAY_FAILURE_STATUS, startedMs, response);
  }
}

const GATEWAY_FAILURE_STATUS = 500;

/** Serve a request between its entry and completion records. */
export function recorded(
  requestClass: RequestClass, request: Request, serve: () => Promise<Response>,
): Promise<Response> {
  observeEntry(requestClass, request);
  return observed(requestClass, Date.now(), serve);
}

/** The Worker's last line (EG-06). Hono's default for an unhandled throw is a
 * plain-text 500 outside every envelope, so `app.onError` routes here instead:
 * one structured record — route class, status and the error's NAME, never its
 * message, which is a server-side string that may carry a DSN or a stack — and
 * the same rejection envelope as every deliberate refusal. */
export function gatewayFailure(error: unknown, requestClass: RequestClass): Response {
  console.warn(JSON.stringify(withRequestId({
    event: "edge_gateway_error",
    class: requestClass,
    status: GATEWAY_FAILURE_STATUS,
    error: error instanceof Error ? error.name : "unknown",
  })));
  return internalError();
}
