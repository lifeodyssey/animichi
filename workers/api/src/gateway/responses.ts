import type { AuthFailure } from "../identity/auth.ts";
import { withRequestId } from "./request-id.ts";
import type { RequestClass } from "./request-record.ts";

/**
 * The ONE envelope every edge rejection answers in (EG-05, issue #1343):
 * `{ error: { code, message? } }`.
 *
 * `apps/web`'s error classifier branches on `error.code`, so a flat
 * `{ error: "…" }` or a plain-text body is not a rejection it can read — and
 * this file has claimed since #537 that "one client parser covers the whole
 * surface" while six sites answered their own shape beside it. Every rejection
 * on this Worker is built here or through `gatewayRejection` at its own site.
 *
 * `message` is optional because some refusals (a tile that is not there) carry
 * nothing a client would render; the CODE never is. The `{ detail }` shapes in
 * `agent-turn-responses.ts` are deliberately NOT this envelope: they mirror the
 * Python routes the turn tier replaced, and they retire with W4.
 */
export function gatewayRejection(code: string, status: number, message?: string): Response {
  return Response.json({ error: message === undefined ? { code } : { code, message } }, { status });
}

const VALID_CREDENTIALS_MESSAGE = "Valid credentials required.";

/** The credential-ABSENT 401: the caller offered nothing this gateway could
 * verify. Deliberately unlogged — on a surface that serves anonymous callers an
 * absent credential is a normal event, while an INVALID one is the #441 signal
 * `unauthorized` below records. */
export function credentialsRequired(): Response {
  return gatewayRejection("unauthorized", 401, VALID_CREDENTIALS_MESSAGE);
}

/** Structured, credential-free record of a rejected credential (issue #441).
 *
 * #441 itself only surfaced through anomalous anonymous spend. Its inverse — a
 * 401 storm from a mis-issued or mis-refreshed token — must not be equally
 * invisible, so every `invalid` verdict is counted at the edge. The token, the
 * header and the identity are deliberately absent from the record — and so is
 * the request's path, which carries session ids; the route class it matched
 * stands in for it so an outage stays separable by route. */
function logInvalidCredential(requestClass: RequestClass): void {
  console.warn(JSON.stringify(withRequestId({
    event: "edge_auth_invalid_credential", class: requestClass, reason: "invalid",
  })));
}

export function unauthorized(requestClass: RequestClass): Response {
  logInvalidCredential(requestClass);
  return credentialsRequired();
}

const VERIFICATION_UNAVAILABLE_MESSAGE =
  "Credentials could not be verified right now. Please retry; do not discard them.";

/** How long a client should wait before presenting the same credential again.
 * Advisory and deliberately short: the resolver re-attempts the JWKS on the very
 * next request, so this only has to stop a client retry loop, not pace the
 * server's own recovery. */
const VERIFICATION_RETRY_AFTER_SECONDS = 30;

/** Structured, credential-free record of a credential we could not check
 * (issue #452). Its 401 sibling counts a 401 storm; this one exists so that the
 * other thing which produces one — the JWKS being unreachable — is not read as
 * the same event. `detail` says which acquisition failure it was, and no token,
 * header or identity is anywhere near it — nor is the request's path, which
 * carries session ids; the route class it matched stands in for it. */
function logVerificationUnavailable(requestClass: RequestClass, detail: string): void {
  console.warn(JSON.stringify(withRequestId({
    event: "edge_auth_verification_unavailable", class: requestClass, reason: "unverifiable", detail,
  })));
}

/** The credential could not be CHECKED (issue #452): the key set the verdict
 * needs never arrived. 503 rather than 401 because 401 is the client's D8 signal
 * to clear its token and mint another, which — against the same outage — is a
 * refresh loop; `Retry-After` and the typed code say "come back" instead. No
 * `WWW-Authenticate` challenge goes out: the credential was never shown to be
 * bad. Built beside `rateLimitedResponse` rather than through `gatewayRejection`
 * for the same reason — it extends the envelope with a header, not a field. */
export function verificationUnavailable(requestClass: RequestClass, detail: string): Response {
  logVerificationUnavailable(requestClass, detail);
  const error = { code: "verification_unavailable", message: VERIFICATION_UNAVAILABLE_MESSAGE };
  return new Response(JSON.stringify({ error }), {
    status: 503,
    headers: { "Content-Type": "application/json", "Retry-After": String(VERIFICATION_RETRY_AFTER_SECONDS) },
  });
}

/** The one branch every presented credential fails through (issues #441, #452):
 * a rejected credential logs the storm record, an absent one is a flat 401, and
 * one we could not check is the 503 the client retries rather than
 * re-authenticates. Shared by the gateway's credential sites and the agent
 * tier's ladder so the three reasons cannot drift apart between them. */
export function authenticationRejection(requestClass: RequestClass, auth: AuthFailure): Response {
  if (auth.reason === "unverifiable") return verificationUnavailable(requestClass, auth.detail);
  return auth.reason === "invalid" ? unauthorized(requestClass) : credentialsRequired();
}

const RATE_LIMIT_MESSAGE = "リクエストが多いみたい。少し待ってね。";

/**
 * The unforgeable identity of the edge's own rate-limit answer (r2 P2-3): a
 * response enters this set ONLY here, at the one construction site of the
 * edge's typed `rate_limited` 429, and propagates only through
 * `propagateRateLimitMarker` when a gateway wrapper REBUILDS a response
 * around the same verdict. No body shape, no header, no status can mint one —
 * an upstream's 429 (even one echoing the same envelope) never carries the
 * mark, which is exactly what `rate_limit_triggered` must distinguish.
 */
const EDGE_RATE_LIMITED = new WeakSet<Response>();

/** Whether this exact response object is the edge's own rate-limit answer (or a wrapper's faithful copy of one). */
export function isEdgeRateLimited(response: Response): boolean {
  return EDGE_RATE_LIMITED.has(response);
}

/**
 * Carry the rate-limit identity across a response rebuild. A wrapper that
 * re-envelopes the same verdict (`withAnonymousCookie`, the HEAD body's
 * strip, the turn re-stamp) must call this on its copy, or the completion
 * record would lose the limiter's mark purely because a header changed hands.
 */
export function propagateRateLimitMarker(source: Response, copy: Response): void {
  if (EDGE_RATE_LIMITED.has(source)) EDGE_RATE_LIMITED.add(copy);
}

/** The one rejection that EXTENDS the envelope rather than being built from it:
 * `retry_after_seconds` is a documented third field of this error object
 * (`RATE_LIMIT_ENVELOPE_FIELDS`) and the same number is also a header. */
export function rateLimitedResponse(retryAfterSeconds: number): Response {
  const error = { code: "rate_limited", message: RATE_LIMIT_MESSAGE, retry_after_seconds: retryAfterSeconds };
  const response = new Response(JSON.stringify({ error }), {
    status: 429,
    headers: { "Content-Type": "application/json", "Retry-After": String(retryAfterSeconds) },
  });
  EDGE_RATE_LIMITED.add(response);
  return response;
}

/** The fail-CLOSED rejection for a class whose durable limiter is unavailable
 * (`#680` AC4). A 503 (typed `rate_limit_unavailable`) tells the client the
 * request did NOT execute and may be retried — distinct from a `429`
 * `rate_limited` (the burst window was exceeded) and from any `quota_*`
 * code, so the three meter kinds stay separable on the wire. */
export function rateLimitUnavailableResponse(): Response {
  return gatewayRejection("rate_limit_unavailable", 503, "Rate limiter temporarily unavailable. Please retry.");
}

/** Issue #537: with the OpenNext catch-all gone, an unmatched path has no
 * owner on this Worker. It answers a hard 404 in the same envelope as every
 * other edge rejection (`unauthorized`, `rate_limited`). Deliberately NOT a
 * friendly 200 "this is an API gateway" page: that is a soft-404 — crawlers
 * index it and clients cannot branch on it. */
export function notFoundResponse(): Response {
  return gatewayRejection("not_found", 404, "No route matches this request.");
}

/** Method gate for the POST-only session-adoption route (SESSION-2 #960): a
 * 405 in the same envelope as the other edge rejections, answered before any
 * downstream binding is reached. A gate that knows the methods its resource
 * answers names them in `allow`, the `Allow` header a 405 carries (RFC 9110
 * §15.5.6). */
export function methodNotAllowed(allow?: string): Response {
  const rejection = gatewayRejection("method_not_allowed", 405, "Method not allowed.");
  if (allow !== undefined) rejection.headers.set("Allow", allow);
  return rejection;
}

/** A body past its route's byte ceiling (`bounded-body.ts`): refused before the
 * rest of it is read. */
export function bodyTooLarge(): Response {
  return gatewayRejection("http_error", 413, "Request body too large.");
}

/** What an unexpected throw answers with (EG-06, issue #1343): the same
 * envelope, and a message that says only that the gateway failed. The thrown
 * error's own message never reaches the client — it is a server-side string
 * that may name a binding, a DSN or a stack. */
export function internalError(): Response {
  return gatewayRejection("internal_error", 500, "The gateway could not complete this request.");
}
