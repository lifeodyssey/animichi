/**
 * The v2 guest itinerary edge surface: planning, stop swap, the validated v2
 * Session stream (fox stages, screenshot recognition, itinerary draft, inline
 * micro-blocks, terminal error), screenshot recognition, check-in outbox sync,
 * auth status and the deferred guest-claim door.
 *
 * Every incoming and outgoing shape is parsed with the contract's strict v2
 * schemas; nothing untrusted crosses the edge unvalidated.
 */

import {
  CheckInOutboxBatchRequestSchema,
  GuestItineraryRequestSchema,
  ItineraryDraftPartSchema,
  SessionStreamPartV2Schema,
  SwapStopRequestSchema,
  SwapStopResponseSchema,
  type GuestItineraryRequest,
  type ItineraryDraftPart,
  type SessionStreamPartV2,
} from "@animichi/contract";
import { z } from "zod";
import { declaredBodyTooLarge, readBoundedBody } from "../gateway/bounded-body.ts";
import { forwardGuestItineraryV2 } from "../gateway/forward.ts";
import { rawParameter } from "../gateway/path-template.ts";
import { authenticationRejection, bodyTooLarge, gatewayRejection, notFoundResponse } from "../gateway/responses.ts";
import type { RouteCall } from "../gateway/route-table.ts";
import { buildScreenshotRecognitionPart } from "./screenshot.ts";
import {
  V2ScreenshotInputSchema,
  V2StreamBodySchema,
  buildStreamParts,
  sseResponse,
  type V2StreamBody,
} from "./session-stream.ts";

/** Bound every v2 JSON body read: the largest guest request is trivially below. */
export const V2_MAX_BODY_BYTES = 64 * 1024;

const GuestClaimBodySchema = z.object({ deviceId: z.string().min(1).max(128) }).strict();
const SessionMessageBodySchema = z.object({ text: z.string().min(1).max(4000) }).strict();

type ParseResult<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly response: Response };

/** Serve `POST /v1/v2/itinerary/plan`. */
export async function v2PlanResponse({ env, request }: RouteCall): Promise<Response> {
  const parsed = await parseRequest(request, GuestItineraryRequestSchema, false);
  if (!parsed.ok) return parsed.response;
  try {
    const draft = await planViaCatalog(env, parsed.data);
    return Response.json(draft);
  } catch {
    return gatewayRejection("upstream_unavailable", 502, "Itinerary planning is unavailable.");
  }
}

/** Serve `POST /v1/v2/itinerary/swap`. */
export async function v2SwapResponse({ request, gates }: RouteCall): Promise<Response> {
  const parsed = await parseRequest(request, SwapStopRequestSchema, false);
  if (!parsed.ok) return parsed.response;
  const answer = gates.v2Sessions.swap(parsed.data);
  return Response.json(SwapStopResponseSchema.parse(answer));
}

/** Serve the v2 Session stream (POST one turn, GET reconnect). */
export async function v2StreamResponse(call: RouteCall): Promise<Response> {
  const sessionId = decodedSessionId(call);
  if (sessionId === null) return notFoundResponse();
  if (call.request.method === "GET") return sseResponse(reconnectParts(call, sessionId));
  const body = await streamBody(call);
  if (!body.ok) return body.response;
  const parts = await buildStreamParts(body.data, (request) => planViaCatalog(call.env, request));
  call.gates.v2Sessions.record(sessionId, parts);
  return sseResponse(parts);
}

/** Serve `POST /v1/v2/sessions/{session_id}/messages`. */
export async function v2SessionMessageResponse(call: RouteCall): Promise<Response> {
  if (decodedSessionId(call) === null) return notFoundResponse();
  const parsed = await parseRequest(call.request, SessionMessageBodySchema, false);
  if (!parsed.ok) return parsed.response;
  return new Response(null, { status: 204 });
}

/** Serve `POST /v1/v2/screenshots/recognize`. */
export async function v2RecognizeResponse({ request }: RouteCall): Promise<Response> {
  const parsed = await parseRequest(request, V2ScreenshotInputSchema, false);
  if (!parsed.ok) return parsed.response;
  const part = buildScreenshotRecognitionPart(parsed.data.screenshotCount, parsed.data.candidates ?? []);
  return Response.json({ candidates: part.candidates, clarification: part.clarification });
}

/** Serve `POST /v1/v2/check-in-outbox/sync`. */
export async function v2OutboxSyncResponse({ request }: RouteCall): Promise<Response> {
  const parsed = await parseRequest(request, CheckInOutboxBatchRequestSchema, false);
  if (!parsed.ok) return parsed.response;
  return new Response(null, { status: 204 });
}

/** Serve `GET /v1/v2/auth/status`. */
export async function v2AuthStatusResponse({ env, request, ctx, gates }: RouteCall): Promise<Response> {
  const auth = await gates.authenticate(request, env, ctx);
  if (auth.ok) return Response.json({ status: "signed_in", accountId: auth.userId });
  return Response.json({ status: "signed_out" });
}

/** Serve `POST /v1/v2/guest/claim` (idempotent, verified human only). */
export async function v2GuestClaimResponse({ env, request, ctx, gates, route }: RouteCall): Promise<Response> {
  const auth = await gates.authenticate(request, env, ctx);
  if (!auth.ok) return authenticationRejection(route.requestClass, auth);
  const parsed = await parseRequest(request, GuestClaimBodySchema, false);
  if (!parsed.ok) return parsed.response;
  return new Response(null, { status: 204 });
}

/** The gateway-validated catalog v2 planning call. */
export async function planViaCatalog(env: RouteCall["env"], request: GuestItineraryRequest): Promise<ItineraryDraftPart> {
  const upstream = await forwardGuestItineraryV2(env, request);
  if (!upstream.ok) throw new Error(`catalog v2 planning answered ${String(upstream.status)}`);
  const parsed = ItineraryDraftPartSchema.safeParse(await upstream.json());
  if (!parsed.success) throw new Error("catalog v2 planning answered an invalid draft");
  return parsed.data;
}

async function streamBody(call: RouteCall): Promise<ParseResult<V2StreamBody>> {
  const parsed = await parseRequest(call.request, V2StreamBodySchema, true);
  if (!parsed.ok) return parsed;
  return { ok: true, data: parsed.data };
}

function reconnectParts(call: RouteCall, sessionId: string): readonly SessionStreamPartV2[] {
  const stored = call.gates.v2Sessions.streamOf(sessionId);
  if (stored !== undefined) return stored;
  return [
    SessionStreamPartV2Schema.parse({ type: "fox_stage", stage: "planning" }),
    SessionStreamPartV2Schema.parse({
      type: "session_error", code: "session_expired", message: "Open a new Session to plan an Itinerary.", retryable: true,
    }),
  ];
}

function decodedSessionId({ route, path }: RouteCall): string | null {
  const raw = rawParameter(route.template, path, "session_id");
  if (raw === undefined) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

async function parseRequest<T>(request: Request, schema: z.ZodType<T>, allowEmpty: boolean): Promise<ParseResult<T>> {
  if (declaredBodyTooLarge(request, V2_MAX_BODY_BYTES)) return { ok: false, response: bodyTooLarge() };
  const probe = await readBoundedBody(request, V2_MAX_BODY_BYTES);
  if (probe.kind === "too_large") return { ok: false, response: bodyTooLarge() };
  const value = parseJson(probe.bytes, allowEmpty);
  if (!value.ok) return { ok: false, response: gatewayRejection("invalid_request", 400, value.message) };
  const parsed = schema.safeParse(value.data);
  if (!parsed.success) return { ok: false, response: gatewayRejection("invalid_request", 400, "The body is not a valid v2 request.") };
  return { ok: true, data: parsed.data };
}

type JsonRead = { readonly ok: true; readonly data: unknown } | { readonly ok: false; readonly message: string };

function parseJson(bytes: Uint8Array, allowEmpty: boolean): JsonRead {
  if (bytes.length === 0) return allowEmpty ? { ok: true, data: {} } : { ok: false, message: "The body is required." };
  try {
    return { ok: true, data: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { ok: false, message: "The body is not valid JSON." };
  }
}
