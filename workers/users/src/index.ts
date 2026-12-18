import { OpenAPIHandler } from "@orpc/openapi/fetch";
import type { FetchHandleResult } from "@orpc/server/fetch";
import { Hono, type Context, type MiddlewareHandler, type Next } from "hono";
import { IDEMPOTENCY_KEY_HEADER, IDEMPOTENCY_KEY_MAX_LENGTH, type UsersErrorCode } from "@animichi/contract";
import {
  AUTHORIZATION_HEADER, REQUEST_ID_HEADER, USER_IDENTITY_HEADER, USER_TYPE_HEADER, acceptedRequestId,
} from "@animichi/contract/internal-binding";
import type { UsersPrisma } from "./db/prisma";
import { definedError } from "./lib/errors";
import { connectedUsersRouter, type UsersRequestContext } from "./request-connection";
import { usersRouter, type UsersContext } from "./router";

/** Users Worker bindings. Secrets are supplied outside wrangler vars. */
export interface Env {
  ENVIRONMENT?: string;
  DATABASE_URL?: string | SecretsStoreSecret;
}

/** Injectable boundaries used by workerd tests. */
export interface UsersAppDeps {
  /** Replace this request's Prisma access — a test seam, never a deployment knob. */
  makePrisma?: (connStr: string) => UsersPrisma;
}

/** In staging the DSN arrives as a Secrets Store binding (#912 PR2): `.get()`
 * resolves the string; the string branch keeps local dev and tests unchanged.
 * A binding still exists when the secret it names is missing and `.get()`
 * rejects; that is the same unconfigured state as an absent binding. */
async function connectionString(env: Env): Promise<string | undefined> {
  const url = env.DATABASE_URL;
  if (url == null) return undefined;
  if (typeof url === "string") return url;
  try {
    return await url.get();
  } catch {
    return undefined;
  }
}

const SAVED_ROUTES_PATH = "/v1/users/saved-routes";

/** A defined oRPC error envelope, built from the contract's error registry. */
function refusal(code: UsersErrorCode): Response {
  const error = definedError(code, {});
  return Response.json(error.toJSON(), { status: error.status });
}

function isResponse(value: unknown): value is Response {
  return value instanceof Response;
}

/** The one operation whose Idempotency-Key is read and bounded: the save create. */
function isSaveOperation(c: Context<{ Bindings: Env }>): boolean {
  return c.req.method === "POST" && new URL(c.req.url).pathname === SAVED_ROUTES_PATH;
}

/** Structured 404 for a path no procedure serves, instead of Hono's plain-text default. */
function notFound(c: Context<{ Bindings: Env }>): Response {
  return c.json({ error: { code: "not_found", message: "No route matches this request." } }, 404);
}

function healthz(c: Context<{ Bindings: Env }>): Response {
  return c.json({ status: "ok", service: "users", env: c.env.ENVIRONMENT ?? "unknown" });
}

/**
 * The internal-identity boundary (AUTH-2 #950): the users service trusts ONLY
 * the edge's verified identity, which arrives over the USERS service binding
 * as `X-User-Id` (the edge stripped `Authorization` and any caller-supplied
 * identity headers first — see workers/api/gateway/forward.ts forwardUsers).
 *
 * A request that still carries `Authorization` is raw bearer access: it did not
 * come from the edge (which deletes the header), so the token is unverified and
 * the request is a defined 401 (`UNAUTHORIZED`). There is no anonymous path
 * here, so a missing identity is also that 401.
 */
function edgeIdentity(c: Context<{ Bindings: Env }>): string | null {
  if (c.req.header(AUTHORIZATION_HEADER) != null) return null;
  if (c.req.header(USER_TYPE_HEADER) !== "human") return null;
  const userId = c.req.header(USER_IDENTITY_HEADER);
  return typeof userId === "string" && userId.length > 0 ? userId : null;
}

/** The identity, retry-safe key and gateway request ID this request is admitted with. */
interface Admission { userId: string; idempotencyKey?: string; requestId?: string }

/** Admission, or the Response that refuses the request before any work. */
function admit(c: Context<{ Bindings: Env }>): Admission | Response {
  const userId = edgeIdentity(c);
  if (userId === null) return refusal("UNAUTHORIZED");
  // The retry-safe create key, forwarded unchanged from the edge; only the
  // save operation reads it, so a key on any other operation is ignored.
  // Reject an over-long token before dispatch, so the ledger never sees an
  // unbounded PK key value.
  const idempotencyKey = isSaveOperation(c) ? c.req.header(IDEMPOTENCY_KEY_HEADER) : undefined;
  if (idempotencyKey !== undefined && idempotencyKey.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
    return refusal("IDEMPOTENCY_KEY_INVALID");
  }
  // The gateway's request ID rides the same binding as the identity above.
  const admitted = { userId, requestId: acceptedRequestId(c.req.header(REQUEST_ID_HEADER)) };
  return idempotencyKey === undefined ? admitted : { ...admitted, idempotencyKey };
}

/** The matched procedure's response; a path no procedure serves falls through to `notFound`. */
async function respond(
  c: Context<{ Bindings: Env }>, next: Next, handled: FetchHandleResult,
): Promise<Response | undefined> {
  if (handled.matched) return c.newResponse(handled.response.body, handled.response);
  await next();
}

interface UsersV1Service {
  /** Opens each request's connection once the input has passed validation (`./request-connection`). */
  apiHandler: OpenAPIHandler<UsersRequestContext>;
  /** Serves the Prisma a test injects through `deps.makePrisma`, which needs no connection. */
  injectedHandler: OpenAPIHandler<UsersContext>;
  deps: UsersAppDeps;
}

async function guardUsersV1(
  service: UsersV1Service,
  c: Context<{ Bindings: Env }, string>, next: Next,
): Promise<Response | undefined> {
  const connStr = await connectionString(c.env);
  if (!connStr) return refusal("USERS_UNAVAILABLE");
  const admission = admit(c);
  if (isResponse(admission)) return admission;
  const injected = service.deps.makePrisma?.(connStr);
  const handled = injected === undefined
    ? await service.apiHandler.handle(c.req.raw, { context: { databaseUrl: connStr, ...admission } })
    : await service.injectedHandler.handle(c.req.raw, { context: { prisma: injected, ...admission } });
  return respond(c, next, handled);
}

/** Create an independently injectable Users Hono application. */
export function createUsersApp(deps: UsersAppDeps = {}): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();
  const apiHandler = new OpenAPIHandler(connectedUsersRouter);
  const injectedHandler = new OpenAPIHandler(usersRouter);
  const usersV1Guard: MiddlewareHandler<{ Bindings: Env }, "/v1/users/*"> = async (c, next) =>
    guardUsersV1({ apiHandler, injectedHandler, deps }, c, next);
  app.get("/healthz", healthz);
  app.use("/v1/users/*", usersV1Guard);
  app.notFound(notFound);
  return app;
}

export default createUsersApp();
export { usersRouter };
export type { UsersRouter } from "./router";
