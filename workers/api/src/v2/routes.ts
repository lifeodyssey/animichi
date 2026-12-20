/**
 * Route-table adapters for the v2 guest edge surface. Each gateway entry hands
 * its RouteCall to the one pure HTTP dispatcher in `surface.ts`; the same
 * dispatcher drives the real-handler conformance tests, so production routing
 * and the client conformance suite cannot drift apart.
 */

import type { Env } from "../env.ts";
import { currentRequestId } from "../gateway/request-id.ts";
import { authenticationRejection } from "../gateway/responses.ts";
import type { RouteCall } from "../gateway/route-table.ts";
import { DurableObjectV2CheckInStore, type V2CheckInStore } from "./check-in-store.ts";
import { handleV2Request, type V2SurfaceDeps } from "./surface.ts";

export { V2_MAX_BODY_BYTES, planViaCatalog } from "./surface.ts";

function resolveCheckIns(
  env: Env,
  injected: V2CheckInStore | undefined,
  fallback: V2CheckInStore,
): V2CheckInStore {
  if (injected !== undefined) return injected;
  if (env.EDGE_GUARD !== undefined) return new DurableObjectV2CheckInStore(env.EDGE_GUARD);
  if (env.APP_ENV === "production" || env.APP_ENV === "staging") {
    throw new Error("EDGE_GUARD binding is required for durable v2 check-in persistence");
  }
  return fallback;
}

function surfaceDeps(call: RouteCall, checkIns?: V2CheckInStore): V2SurfaceDeps {
  return {
    env: call.env,
    sessions: call.gates.v2Sessions,
    checkIns: checkIns ?? call.gates.v2CheckIns ?? call.gates.v2CheckInFallback,
    screenshots: call.gates.v2Screenshots,
    authenticate: () => call.gates.authenticate(call.request, call.env, call.ctx),
    requestId: currentRequestId(),
    rejectAuth: (auth) => authenticationRejection(call.route.requestClass, auth),
  };
}

export function v2PlanResponse(call: RouteCall): Promise<Response> {
  return handleV2Request(call.request, surfaceDeps(call));
}

export function v2SwapResponse(call: RouteCall): Promise<Response> {
  return handleV2Request(call.request, surfaceDeps(call));
}

export function v2StreamResponse(call: RouteCall): Promise<Response> {
  return handleV2Request(call.request, surfaceDeps(call));
}

export function v2SessionMessageResponse(call: RouteCall): Promise<Response> {
  return handleV2Request(call.request, surfaceDeps(call));
}

export function v2RecognizeResponse(call: RouteCall): Promise<Response> {
  return handleV2Request(call.request, surfaceDeps(call));
}

export function v2OutboxSyncResponse(call: RouteCall): Promise<Response> {
  const checkIns = resolveCheckIns(call.env, call.gates.v2CheckIns, call.gates.v2CheckInFallback);
  return handleV2Request(call.request, surfaceDeps(call, checkIns));
}

export function v2AuthStatusResponse(call: RouteCall): Promise<Response> {
  return handleV2Request(call.request, surfaceDeps(call));
}

export function v2GuestClaimResponse(call: RouteCall): Promise<Response> {
  return handleV2Request(call.request, surfaceDeps(call));
}
