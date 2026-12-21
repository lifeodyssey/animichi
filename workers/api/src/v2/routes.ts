/**
 * Route-table adapters for the v2 guest edge surface. Every entry first
 * authenticates once, rate-limits on the existing durable EdgeGuard cell before
 * any catalog/users work, resolves the durable v2 stores from the environment,
 * and then hands the RouteCall to the one pure HTTP dispatcher in `surface.ts`.
 */

import type { Env } from "../env.ts";
import { clientIpOf } from "../gateway/read-key.ts";
import { currentRequestId } from "../gateway/request-id.ts";
import { authenticationRejection } from "../gateway/responses.ts";
import type { RouteCall } from "../gateway/route-table.ts";
import { guardPolicy } from "../protect/burst-guard.ts";
import {
  authenticatedRateLimitKey,
  authRateLimitConfigFrom,
  rateLimitConfigFrom,
} from "../protect/rate-limiter.ts";
import { DurableObjectV2CheckInStore, type V2CheckInStore } from "./check-in-store.ts";
import { DurableObjectV2GuestClaimStore, type V2GuestClaimStore } from "./guest-claim-store.ts";
import { DurableObjectV2SessionStore, type V2SessionStorePort } from "./session-store.ts";
import { handleV2Request, type V2AuthResult, type V2SurfaceDeps } from "./surface.ts";

export { V2_MAX_BODY_BYTES, planViaCatalog } from "./surface.ts";

function durableRequired(env: Env): boolean {
  return env.APP_ENV === "production" || env.APP_ENV === "staging";
}

function resolveSessions(
  env: Env,
  injected: V2SessionStorePort | undefined,
  fallback: V2SessionStorePort,
): V2SessionStorePort {
  if (injected !== undefined) return injected;
  if (env.EDGE_GUARD !== undefined) return new DurableObjectV2SessionStore(env.EDGE_GUARD);
  if (durableRequired(env)) throw new Error("EDGE_GUARD binding is required for durable v2 session persistence");
  return fallback;
}

function resolveCheckIns(
  env: Env,
  injected: V2CheckInStore | undefined,
  fallback: V2CheckInStore,
): V2CheckInStore {
  if (injected !== undefined) return injected;
  if (env.EDGE_GUARD !== undefined) return new DurableObjectV2CheckInStore(env.EDGE_GUARD);
  if (durableRequired(env)) throw new Error("EDGE_GUARD binding is required for durable v2 check-in persistence");
  return fallback;
}

function resolveClaims(
  env: Env,
  injected: V2GuestClaimStore | undefined,
  fallback: V2GuestClaimStore,
): V2GuestClaimStore {
  if (injected !== undefined) return injected;
  if (env.EDGE_GUARD !== undefined) return new DurableObjectV2GuestClaimStore(env.EDGE_GUARD);
  if (durableRequired(env)) throw new Error("EDGE_GUARD binding is required for durable v2 guest-claim persistence");
  return fallback;
}

/** The stable anonymous meter key for the v2 guest surface: the server-derived
 * connecting IP shared with the gateway's anonymous reads, never the
 * caller-supplied guest token (which can be rotated per request). */
export function v2RateLimitKey(request: Request, auth: V2AuthResult): Promise<string> {
  if (auth.ok) return Promise.resolve(authenticatedRateLimitKey(auth.userId));
  const ip = clientIpOf(request);
  return Promise.resolve(ip === undefined ? "v2:ip:unknown" : `v2:ip:${ip}`);
}

function surfaceDeps(call: RouteCall, auth: V2AuthResult): V2SurfaceDeps {
  const sessions = resolveSessions(call.env, call.gates.v2Sessions, call.gates.v2SessionFallback);
  const checkIns = resolveCheckIns(call.env, call.gates.v2CheckIns, call.gates.v2CheckInFallback);
  const claims = resolveClaims(call.env, call.gates.v2Claims, call.gates.v2ClaimFallback);
  return {
    env: call.env,
    sessions,
    checkIns,
    claims,
    screenshots: call.gates.v2Screenshots,
    authenticate: () => Promise.resolve(auth),
    requestId: currentRequestId(),
    rejectAuth: (failure) => authenticationRejection(call.route.requestClass, failure),
  };
}

async function limitedV2Response(call: RouteCall, auth: V2AuthResult): Promise<Response> {
  const key = await v2RateLimitKey(call.request, auth);
  const config = auth.ok ? authRateLimitConfigFrom(call.env) : rateLimitConfigFrom(call.env);
  const guarded = await guardPolicy(call.env, call.route.rate, key, config);
  if (guarded !== null) return guarded;
  return handleV2Request(call.request, surfaceDeps(call, auth));
}

async function guardedV2Response(call: RouteCall): Promise<Response> {
  const auth = await call.gates.authenticate(call.request, call.env, call.ctx);
  if (!auth.ok && auth.reason !== "absent") return authenticationRejection(call.route.requestClass, auth);
  return limitedV2Response(call, auth);
}

export function v2PlanResponse(call: RouteCall): Promise<Response> {
  return guardedV2Response(call);
}

export function v2SwapResponse(call: RouteCall): Promise<Response> {
  return guardedV2Response(call);
}

export function v2StreamResponse(call: RouteCall): Promise<Response> {
  return guardedV2Response(call);
}

export function v2SessionMessageResponse(call: RouteCall): Promise<Response> {
  return guardedV2Response(call);
}

export function v2RecognizeResponse(call: RouteCall): Promise<Response> {
  return guardedV2Response(call);
}

export function v2OutboxSyncResponse(call: RouteCall): Promise<Response> {
  return guardedV2Response(call);
}

export async function v2AuthStatusResponse(call: RouteCall): Promise<Response> {
  const auth = await call.gates.authenticate(call.request, call.env, call.ctx);
  return limitedV2Response(call, auth);
}

export function v2GuestClaimResponse(call: RouteCall): Promise<Response> {
  return guardedV2Response(call);
}
