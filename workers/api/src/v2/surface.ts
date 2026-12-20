/**
 * Pure v2 guest edge surface: planning, stop swap, the validated v2 Session
 * stream (fox stages, screenshot recognition, itinerary draft, inline
 * micro-blocks, terminal error), screenshot recognition, check-in outbox sync,
 * auth status and the deferred guest-claim door.
 *
 * No Worker/env types live here: `gateway/route-table.ts` wrappers and the
 * real-handler conformance tests both drive this one HTTP dispatcher, so the
 * client adapter and the production edge cannot drift apart.
 */

import {
  CheckInOutboxBatchRequestSchema,
  GuestItineraryRequestSchema,
  ItineraryDraftPartSchema,
  MAX_ITINERARY_POINTS,
  MicroBlockSchema,
  SessionStreamPartV2Schema,
  SwapStopRequestSchema,
  SwapStopResponseSchema,
  type GuestItineraryRequest,
  type ItineraryDraftPart,
  type SessionStreamPartV2,
} from "@animichi/contract";
import { z } from "zod";
import { declaredBodyTooLarge, readBoundedBody } from "../gateway/bounded-body.ts";
import type { V2CheckInStore } from "./check-in-store.ts";
import { InvalidInputError } from "./plan-error.ts";
import { buildScreenshotRecognitionPart, screenshotImagesOf, screenshotCountOf } from "./screenshot.ts";
import type { V2ScreenshotRecognizer } from "./screenshot-recognizer.ts";
import {
  V2ScreenshotInputSchema,
  V2StreamBodySchema,
  buildStreamParts,
  sseResponse,
  type V2StreamBody,
} from "./session-stream.ts";
import type { V2SessionStorePort } from "./session-store.ts";

/** Bound every v2 JSON body read: the largest guest request is trivially below. */
export const V2_MAX_BODY_BYTES = 64 * 1024;

export interface V2CatalogBinding {
  fetch(request: Request): Promise<Response>;
}

export interface V2SurfaceEnv {
  readonly CATALOG: V2CatalogBinding;
}

export type V2AuthResult =
  | { readonly ok: true; readonly userId: string; readonly userType: "human" }
  | { readonly ok: false; readonly reason: "absent" }
  | { readonly ok: false; readonly reason: "invalid" }
  | { readonly ok: false; readonly reason: "unverifiable"; readonly detail: string };

export type V2AuthFailure = Extract<V2AuthResult, { ok: false }>;

/** Everything the pure v2 HTTP surface reads from its host. */
export interface V2SurfaceDeps {
  readonly env: V2SurfaceEnv;
  readonly sessions: V2SessionStorePort;
  readonly checkIns: V2CheckInStore;
  readonly screenshots: V2ScreenshotRecognizer;
  readonly authenticate: () => Promise<V2AuthResult>;
  readonly requestId?: string | undefined;
  readonly rejectAuth?: (auth: V2AuthFailure) => Response;
}

const GuestClaimBodySchema = z.object({ deviceId: z.string().min(1).max(128) }).strict();
const SessionMessageBodySchema = z.object({
  text: z.string().min(1).max(4000),
  request: GuestItineraryRequestSchema.optional(),
  screenshots: V2ScreenshotInputSchema.optional(),
  microBlocks: z.array(MicroBlockSchema).max(MAX_ITINERARY_POINTS).optional(),
}).strict();
type SessionMessage = z.infer<typeof SessionMessageBodySchema>;

type ParseResult<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly response: Response };

type SurfaceHandler = (request: Request, deps: V2SurfaceDeps) => Promise<Response>;

const SIMPLE_ROUTES: Readonly<Record<string, SurfaceHandler>> = {
  "POST /v1/v2/itinerary/plan": v2PlanResponse,
  "POST /v1/v2/itinerary/swap": v2SwapResponse,
  "POST /v1/v2/screenshots/recognize": v2RecognizeResponse,
  "POST /v1/v2/check-in-outbox/sync": v2OutboxSyncResponse,
  "GET /v1/v2/auth/status": v2AuthStatusResponse,
  "POST /v1/v2/guest/claim": v2GuestClaimResponse,
};

/** Serve any v2 path/method on the pure edge surface, or answer not found. */
export async function handleV2Request(request: Request, deps: V2SurfaceDeps): Promise<Response> {
  const path = new URL(request.url).pathname;
  const handler = SIMPLE_ROUTES[`${request.method} ${path}`];
  if (handler !== undefined) return handler(request, deps);
  return sessionPathResponse(request, deps);
}

function sessionPathResponse(request: Request, deps: V2SurfaceDeps): Promise<Response> {
  const path = new URL(request.url).pathname;
  const match = /^\/v1\/v2\/sessions\/([^/]+)\/(stream|messages)$/.exec(path);
  if (match === null) return Promise.resolve(notFoundResponse());
  const sessionId = decodedSessionId(match[1]);
  if (sessionId === null) return Promise.resolve(notFoundResponse());
  if (match[2] === "messages") return messagesMethod(request, deps, sessionId);
  return streamMethod(request, deps, sessionId);
}

function messagesMethod(request: Request, deps: V2SurfaceDeps, sessionId: string): Promise<Response> {
  if (request.method !== "POST") return Promise.resolve(notFoundResponse());
  return v2SessionMessageResponse(request, deps, sessionId);
}

function streamMethod(request: Request, deps: V2SurfaceDeps, sessionId: string): Promise<Response> {
  if (request.method === "GET") return Promise.resolve(sseResponse(reconnectParts(deps, sessionId)));
  if (request.method !== "POST") return Promise.resolve(notFoundResponse());
  return v2StreamResponse(request, deps, sessionId);
}

function decodedSessionId(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

async function v2PlanResponse(request: Request, deps: V2SurfaceDeps): Promise<Response> {
  const parsed = await parseRequest(request, GuestItineraryRequestSchema, false);
  if (!parsed.ok) return parsed.response;
  try {
    const draft = await planViaCatalog(deps.env, parsed.data, deps.requestId);
    return Response.json(draft);
  } catch (error: unknown) {
    if (error instanceof InvalidInputError) return invalidInputResponse(error);
    return rejection("upstream_unavailable", 502, "Itinerary planning is unavailable.");
  }
}

async function v2SwapResponse(request: Request, deps: V2SurfaceDeps): Promise<Response> {
  const parsed = await parseRequest(request, SwapStopRequestSchema, false);
  if (!parsed.ok) return parsed.response;
  return Response.json(SwapStopResponseSchema.parse(deps.sessions.swap(parsed.data)));
}

async function v2StreamResponse(request: Request, deps: V2SurfaceDeps, sessionId: string): Promise<Response> {
  const parsed = await parseRequest(request, V2StreamBodySchema, true);
  if (!parsed.ok) return parsed.response;
  const parts = await buildStreamParts(
    parsed.data,
    (input) => planViaCatalog(deps.env, input, deps.requestId),
    deps.screenshots,
  );
  if (parsed.data.request !== undefined) deps.sessions.rememberRequest?.(sessionId, parsed.data.request);
  await deps.sessions.record(sessionId, parts);
  return sseResponse(parts);
}

async function v2SessionMessageResponse(request: Request, deps: V2SurfaceDeps, sessionId: string): Promise<Response> {
  const parsed = await parseRequest(request, SessionMessageBodySchema, false);
  if (!parsed.ok) return parsed.response;
  const parts = await messageParts(deps, sessionId, parsed.data);
  await deps.sessions.record(sessionId, parts);
  return new Response(null, { status: 204 });
}

async function messageParts(deps: V2SurfaceDeps, sessionId: string, message: SessionMessage): Promise<readonly SessionStreamPartV2[]> {
  const request = message.request ?? deps.sessions.lastRequest?.(sessionId);
  if (message.request !== undefined) deps.sessions.rememberRequest?.(sessionId, message.request);
  const body: V2StreamBody = {
    ...(request === undefined ? {} : { request }),
    ...(message.screenshots === undefined ? {} : { screenshots: message.screenshots }),
    ...(message.microBlocks === undefined ? {} : { microBlocks: message.microBlocks }),
  };
  return await buildStreamParts(body, (input) => planViaCatalog(deps.env, input, deps.requestId), deps.screenshots);
}

async function v2RecognizeResponse(request: Request, deps: V2SurfaceDeps): Promise<Response> {
  const parsed = await parseRequest(request, V2ScreenshotInputSchema, false);
  if (!parsed.ok) return parsed.response;
  const count = screenshotCountOf(parsed.data);
  const candidates = parsed.data.candidates ?? await deps.screenshots.recognize(screenshotImagesOf(parsed.data, count));
  const part = buildScreenshotRecognitionPart(count, candidates);
  return Response.json({ candidates: part.candidates, clarification: part.clarification });
}

async function v2OutboxSyncResponse(request: Request, deps: V2SurfaceDeps): Promise<Response> {
  const parsed = await parseRequest(request, CheckInOutboxBatchRequestSchema, false);
  if (!parsed.ok) return parsed.response;
  const results = await deps.checkIns.apply(parsed.data.deviceId, parsed.data.entries);
  return Response.json({ results });
}

async function v2AuthStatusResponse(_request: Request, deps: V2SurfaceDeps): Promise<Response> {
  const auth = await deps.authenticate();
  if (auth.ok) return Response.json({ status: "signed_in", accountId: auth.userId });
  return Response.json({ status: "signed_out" });
}

async function v2GuestClaimResponse(request: Request, deps: V2SurfaceDeps): Promise<Response> {
  const auth = await deps.authenticate();
  if (!auth.ok) return rejectedAuth(deps, auth);
  const parsed = await parseRequest(request, GuestClaimBodySchema, false);
  if (!parsed.ok) return parsed.response;
  return new Response(null, { status: 204 });
}

function rejectedAuth(deps: V2SurfaceDeps, auth: V2AuthFailure): Response {
  if (deps.rejectAuth !== undefined) return deps.rejectAuth(auth);
  if (auth.reason === "unverifiable") return rejection("verification_unavailable", 503, "Credentials could not be verified right now. Please retry; do not discard them.");
  return rejection("unauthorized", 401, "Valid credentials required.");
}

/** The gateway-validated catalog v2 planning call. */
export async function planViaCatalog(env: V2SurfaceEnv, request: GuestItineraryRequest, requestId?: string): Promise<ItineraryDraftPart> {
  const upstream = await forwardGuestItineraryV2(env, request, requestId);
  if (!upstream.ok) throw await catalogPlanError(upstream);
  const parsed = ItineraryDraftPartSchema.safeParse(await upstream.json());
  if (!parsed.success) throw new Error("catalog v2 planning answered an invalid draft");
  return parsed.data;
}

function forwardGuestItineraryV2(env: V2SurfaceEnv, request: GuestItineraryRequest, requestId?: string): Promise<Response> {
  const headers = new Headers({ "Content-Type": "application/json", Accept: "application/json" });
  if (requestId !== undefined) headers.set("X-Request-Id", requestId);
  return env.CATALOG.fetch(new Request(new URL("/catalog/v2/itinerary", "https://catalog.internal"), {
    method: "POST", headers, body: JSON.stringify(request),
  }));
}

async function catalogPlanError(upstream: Response): Promise<Error> {
  const status = upstream.status;
  if (status !== 404 && status !== 422) return new Error(`catalog v2 planning answered ${String(status)}`);
  const body = await safeJson(upstream);
  if (!isInvalidInputBody(body)) return new Error(`catalog v2 planning answered ${String(status)}`);
  return new InvalidInputError(missingPointIdsOf(body));
}

async function safeJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function isInvalidInputBody(body: unknown): boolean {
  if (body === null || typeof body !== "object") return false;
  const record = body as Record<string, unknown>;
  const error = record.error;
  if (error === "invalid_input") return true;
  if (error !== null && typeof error === "object") return (error as Record<string, unknown>).code === "invalid_input";
  return record.code === "invalid_input";
}

function missingPointIdsOf(body: unknown): readonly string[] {
  if (body === null || typeof body !== "object") return [];
  const ids = (body as Record<string, unknown>).missingPointIds;
  if (!Array.isArray(ids)) return [];
  return ids.filter((id): id is string => typeof id === "string");
}

function invalidInputResponse(error: InvalidInputError): Response {
  const payload = {
    code: "invalid_input",
    message: error.message,
    retryable: false,
    missingPointIds: error.missingPointIds,
  };
  return Response.json({ error: payload }, { status: 422 });
}

function reconnectParts(deps: V2SurfaceDeps, sessionId: string): readonly SessionStreamPartV2[] {
  if (deps.sessions.isExpired?.(sessionId) === true) return expiredParts();
  return deps.sessions.streamOf(sessionId) ?? readyParts();
}

function readyParts(): readonly SessionStreamPartV2[] {
  return [SessionStreamPartV2Schema.parse({ type: "fox_stage", stage: "recognizing" })];
}

function expiredParts(): readonly SessionStreamPartV2[] {
  return [
    ...readyParts(),
    SessionStreamPartV2Schema.parse({
      type: "session_error", code: "session_expired", message: "Open a new Session to plan an Itinerary.", retryable: true,
    }),
  ];
}

async function parseRequest<T>(request: Request, schema: z.ZodType<T>, allowEmpty: boolean): Promise<ParseResult<T>> {
  if (declaredBodyTooLarge(request, V2_MAX_BODY_BYTES)) return { ok: false, response: bodyTooLargeResponse() };
  const probe = await readBoundedBody(request, V2_MAX_BODY_BYTES);
  if (probe.kind === "too_large") return { ok: false, response: bodyTooLargeResponse() };
  const value = parseJson(probe.bytes, allowEmpty);
  if (!value.ok) return { ok: false, response: rejection("invalid_request", 400, value.message) };
  const parsed = schema.safeParse(value.data);
  if (!parsed.success) return { ok: false, response: rejection("invalid_request", 400, "The body is not a valid v2 request.") };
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

function rejection(code: string, status: number, message?: string): Response {
  return Response.json(message === undefined ? { error: { code } } : { error: { code, message } }, { status });
}

function notFoundResponse(): Response {
  return rejection("not_found", 404, "No route matches this request.");
}

function bodyTooLargeResponse(): Response {
  return rejection("http_error", 413, "Request body too large.");
}
