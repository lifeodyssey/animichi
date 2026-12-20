/**
 * Route-table adapters for the v2 guest edge surface. Each gateway entry hands
 * its RouteCall to the one pure HTTP dispatcher in `surface.ts`; the same
 * dispatcher drives the real-handler conformance tests, so production routing
 * and the client conformance suite cannot drift apart.
 */

import { currentRequestId } from "../gateway/request-id.ts";
import { authenticationRejection } from "../gateway/responses.ts";
import type { RouteCall } from "../gateway/route-table.ts";
import { handleV2Request, type V2SurfaceDeps } from "./surface.ts";

export { V2_MAX_BODY_BYTES, planViaCatalog } from "./surface.ts";

function surfaceDeps(call: RouteCall): V2SurfaceDeps {
  return {
    env: call.env,
    sessions: call.gates.v2Sessions,
    checkIns: call.gates.v2CheckIns,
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
  return handleV2Request(call.request, surfaceDeps(call));
}

export function v2AuthStatusResponse(call: RouteCall): Promise<Response> {
  return handleV2Request(call.request, surfaceDeps(call));
}

export function v2GuestClaimResponse(call: RouteCall): Promise<Response> {
  return handleV2Request(call.request, surfaceDeps(call));
}
