/**
 * Inbound HTTP boundary for v2 guest Itinerary planning:
 * `POST /catalog/v2/itinerary`. Validates the guest request once with the
 * contract's bounded v2 schema, plans through the deep module, and validates
 * the answer before it leaves the Worker.
 */

import type { GuestItineraryRequest } from "@animichi/contract";
import { GuestItineraryRequestSchema, ItineraryDraftPartSchema } from "@animichi/contract";
import { planGuestItineraryV2 } from "../../../application/guest-itinerary-v2";
import type { PointsForRoutePort } from "../../../application/plan-itinerary";
import type { CatalogItineraryPlanner } from "../../../domain/itinerary/catalog-itinerary-planner";

/** One request's data connection: the point loader and the disposal that gives the connection back. */
export interface GuestItineraryV2Connection {
  readonly port: PointsForRoutePort;
  [Symbol.asyncDispose](): Promise<void>;
}

export interface GuestItineraryV2Deps {
  /** Opens the request's connection after the body validates; `null` when no database is configured. */
  readonly connect: () => Promise<GuestItineraryV2Connection | null>;
  readonly draftId: () => string;
  readonly planner?: CatalogItineraryPlanner;
}

/** Serve one validated v2 guest planning request. */
export async function handleGuestItineraryV2(request: Request, deps: GuestItineraryV2Deps): Promise<Response> {
  const parsed = await parsedRequest(request);
  if (!parsed.ok) return jsonError(parsed.message, 400);
  const connection = await deps.connect();
  if (connection === null) return jsonError("catalog database not configured", 503);
  await using opened = connection;
  return await planResponse(parsed.request, opened.port, deps);
}

async function planResponse(
  request: GuestItineraryRequest,
  port: PointsForRoutePort,
  deps: GuestItineraryV2Deps,
): Promise<Response> {
  const outcome = await planGuestItineraryV2(port, request, { draftId: deps.draftId(), planner: deps.planner });
  if (outcome.kind === "no_known_points") return noKnownPointsResponse(outcome.missingPointIds);
  const checked = ItineraryDraftPartSchema.safeParse(outcome.draft);
  if (!checked.success) return jsonError("planning_failed", 500);
  return Response.json(checked.data);
}

type ParsedRequest =
  | { readonly ok: true; readonly request: GuestItineraryRequest }
  | { readonly ok: false; readonly message: string };

async function parsedRequest(request: Request): Promise<ParsedRequest> {
  const body = await readJson(request);
  if (body === undefined) return { ok: false, message: "The body is not valid JSON." };
  const parsed = GuestItineraryRequestSchema.safeParse(body);
  if (!parsed.success) return { ok: false, message: "The body is not a valid guest itinerary request." };
  return { ok: true, request: parsed.data };
}

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

function jsonError(error: string, status: number): Response {
  return Response.json({ error }, { status });
}

function noKnownPointsResponse(missingPointIds: readonly string[]): Response {
  return Response.json({
    error: "invalid_input",
    code: "invalid_input",
    message: "No known Points matched the request.",
    retryable: false,
    missingPointIds: [...missingPointIds],
  }, { status: 422 });
}
