import { ROUTE_PLANNING_MAX_BODY_BYTES, RoutePlanningInput } from "@animichi/contract/route-planning";
import { guardPolicy } from "../protect/burst-guard.ts";
import { authenticatedRateLimitKey, authRateLimitConfigFrom } from "../protect/rate-limiter.ts";
import { declaredBodyTooLarge, readBoundedBody } from "./bounded-body.ts";
import { forwardItinerary } from "./forward.ts";
import { authenticationRejection, bodyTooLarge, gatewayRejection } from "./responses.ts";
import type { RouteCall } from "./route-table.ts";

/**
 * `POST /v1/itinerary`: the signed-in door to the catalog's private
 * `planItinerary`. Its gates run in the order the users routes run theirs
 * (verified account, then the route's rate cell) and only then read the body,
 * so a caller who is refused or limited costs the gateway no body at all. What
 * is forwarded is what the contract's bounded schema parsed, never the caller's
 * bytes.
 */
type Plan = { readonly ok: true; readonly input: RoutePlanningInput } | { readonly ok: false; readonly refusal: Response };

export async function itineraryResponse({ env, request, ctx, gates, route }: RouteCall): Promise<Response> {
  const auth = await gates.authenticate(request, env, ctx);
  if (!auth.ok) return authenticationRejection(route.requestClass, auth);
  const guarded = await guardPolicy(env, route.rate, authenticatedRateLimitKey(auth.userId), authRateLimitConfigFrom(env));
  if (guarded !== null) return guarded;
  const plan = await requestedPlan(request);
  return plan.ok ? forwardItinerary(env, plan.input) : plan.refusal;
}

async function requestedPlan(request: Request): Promise<Plan> {
  if (declaredBodyTooLarge(request, ROUTE_PLANNING_MAX_BODY_BYTES)) return { ok: false, refusal: bodyTooLarge() };
  const probe = await readBoundedBody(request, ROUTE_PLANNING_MAX_BODY_BYTES);
  if (probe.kind === "too_large") return { ok: false, refusal: bodyTooLarge() };
  return parsedPlan(probe.bytes);
}

function parsedPlan(bytes: Uint8Array): Plan {
  const parsed = RoutePlanningInput.safeParse(jsonOf(bytes));
  if (parsed.success) return { ok: true, input: parsed.data };
  return { ok: false, refusal: gatewayRejection("invalid_request", 400, "The body is not a valid itinerary request.") };
}

/** The bytes as JSON, or `undefined` for text that is not: the schema refuses it. */
function jsonOf(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}
