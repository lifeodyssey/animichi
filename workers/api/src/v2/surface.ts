/**
 * Pure v2 guest edge surface: planning, stop swap, the validated v2 Session
 * stream (fox stages, screenshot recognition, itinerary draft, inline
 * micro-blocks, terminal error), screenshot recognition, check-in outbox sync,
 * auth status and the idempotent guest-claim door.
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
  SavedRoute,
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
import { V2ClaimConflictError, V2ClaimStorageError } from "./claim-errors.ts";
import type { V2GuestClaimKey, V2GuestClaimStore } from "./guest-claim-store.ts";
import { digestGuestToken, guestTokenDigestOf, type V2GuestAccess } from "./guest-token.ts";
import { InvalidInputError } from "./plan-error.ts";
import { buildScreenshotRecognitionPart, screenshotImagesOf, screenshotCountOf } from "./screenshot.ts";
import type { V2ScreenshotRecognizer } from "./screenshot-recognizer.ts";
import {
  V2_MAX_SCREENSHOT_BODY_BYTES,
  V2ScreenshotInputSchema,
  V2StreamBodySchema,
  buildStreamParts,
  sseResponse,
  type V2StreamBody,
} from "./session-stream.ts";
import type { V2SessionSnapshot, V2SessionStorePort } from "./session-store.ts";

/** Bound every v2 JSON body read without screenshots: the largest guest request is trivially below. */
export const V2_MAX_BODY_BYTES = 64 * 1024;

export interface V2CatalogBinding {
  fetch(request: Request): Promise<Response>;
}

export interface V2UsersBinding {
  fetch(request: Request): Promise<Response>;
}

export interface V2SurfaceEnv {
  readonly CATALOG: V2CatalogBinding;
  readonly USERS?: V2UsersBinding;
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
  readonly claims: V2GuestClaimStore;
  readonly screenshots: V2ScreenshotRecognizer;
  readonly authenticate: () => Promise<V2AuthResult>;
  readonly requestId?: string | undefined;
  readonly rejectAuth?: (auth: V2AuthFailure) => Response;
}

const GuestClaimBodySchema = z.object({
  deviceId: z.string().min(1).max(128),
  sessionId: z.string().min(1).max(128).optional(),
  guestDraftId: z.string().min(1).max(128).optional(),
  title: z.string().min(1).max(200).optional(),
  pointIds: z.array(z.string().min(1).max(128)).min(1).max(MAX_ITINERARY_POINTS).optional(),
}).strict().superRefine((body, ctx) => {
  if ((body.title === undefined) !== (body.pointIds === undefined)) {
    ctx.addIssue({ code: "custom", path: ["title"], message: "title and pointIds must be supplied together" });
  }
});
type GuestClaimBody = z.infer<typeof GuestClaimBodySchema>;

const SessionMessageBodySchema = z.object({
  text: z.string().min(1).max(4000),
  request: GuestItineraryRequestSchema.optional(),
  screenshots: V2ScreenshotInputSchema.optional(),
  microBlocks: z.array(MicroBlockSchema).max(MAX_ITINERARY_POINTS).optional(),
}).strict();
type SessionMessage = z.infer<typeof SessionMessageBodySchema>;

type ParseResult<T> = { readonly ok: true; readonly data: T } | { readonly ok: false; readonly response: Response };
type SurfaceHandler = (request: Request, deps: V2SurfaceDeps) => Promise<Response>;
type RequestAuth =
  | { readonly ok: true; readonly access: V2GuestAccess; readonly userId: string | undefined }
  | { readonly ok: false; readonly response: Response };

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
  if (request.method === "GET") return v2StreamGetResponse(request, deps, sessionId);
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

/** Read the caller's capability token and verified identity once per request. */
async function requestAuth(request: Request, deps: V2SurfaceDeps): Promise<RequestAuth> {
  const auth = await deps.authenticate();
  if (!auth.ok && auth.reason !== "absent") return { ok: false, response: rejectedAuth(deps, auth) };
  const tokenDigest = await guestTokenDigestOf(request);
  const userId = auth.ok ? auth.userId : undefined;
  return { ok: true, userId, access: { tokenDigest, userId } };
}

async function v2PlanResponse(request: Request, deps: V2SurfaceDeps): Promise<Response> {
  const authFailure = await authGate(deps);
  if (authFailure !== null) return authFailure;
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
  const auth = await requestAuth(request, deps);
  if (!auth.ok) return auth.response;
  const result = await deps.sessions.swap(parsed.data, auth.access);
  if (!result.ok) return "expired" in result ? expiredSwapResponse() : accessDenialResponse(result.reason);
  return Response.json(SwapStopResponseSchema.parse(result.response));
}

type SessionAdmission =
  | { readonly ok: true; readonly access: V2GuestAccess; readonly snapshot: V2SessionSnapshot }
  | { readonly ok: false; readonly response: Response };

async function admitSessionRequest(
  request: Request,
  deps: V2SurfaceDeps,
  sessionId: string,
): Promise<SessionAdmission> {
  const auth = await requestAuth(request, deps);
  if (!auth.ok) return auth;
  const ensured = await deps.sessions.ensure(sessionId, auth.access);
  if (!ensured.ok) return { ok: false, response: accessDenialResponse(ensured.reason) };
  return { ok: true, access: auth.access, snapshot: ensured.snapshot };
}

async function recordSessionStream(
  deps: V2SurfaceDeps,
  sessionId: string,
  parts: readonly SessionStreamPartV2[],
  access: V2GuestAccess,
  request: GuestItineraryRequest | undefined,
): Promise<Response> {
  const recorded = await deps.sessions.record(sessionId, parts, access, request);
  if (!recorded.ok) return "expired" in recorded ? sseResponse(expiredParts()) : accessDenialResponse(recorded.reason);
  return sseResponse(parts);
}

async function v2StreamGetResponse(request: Request, deps: V2SurfaceDeps, sessionId: string): Promise<Response> {
  const admitted = await admitSessionRequest(request, deps, sessionId);
  if (!admitted.ok) return admitted.response;
  return sseResponse(admitted.snapshot.expired ? expiredParts() : admitted.snapshot.parts ?? readyParts());
}

async function v2StreamResponse(request: Request, deps: V2SurfaceDeps, sessionId: string): Promise<Response> {
  const admitted = await admitSessionRequest(request, deps, sessionId);
  if (!admitted.ok) return admitted.response;
  const parsed = await parseRequest(request, V2StreamBodySchema, true, V2_MAX_SCREENSHOT_BODY_BYTES);
  if (!parsed.ok) return parsed.response;
  if (admitted.snapshot.expired) return sseResponse(expiredParts());
  const parts = await buildStreamParts(
    parsed.data,
    (input) => planViaCatalog(deps.env, input, deps.requestId),
    deps.screenshots,
  );
  return recordSessionStream(deps, sessionId, parts, admitted.access, parsed.data.request);
}

async function v2SessionMessageResponse(request: Request, deps: V2SurfaceDeps, sessionId: string): Promise<Response> {
  const admitted = await admitSessionRequest(request, deps, sessionId);
  if (!admitted.ok) return admitted.response;
  const parsed = await parseRequest(request, SessionMessageBodySchema, false, V2_MAX_SCREENSHOT_BODY_BYTES);
  if (!parsed.ok) return parsed.response;
  if (admitted.snapshot.expired) return sseResponse(expiredParts());
  const parts = await messageParts(deps, admitted.snapshot.request, parsed.data);
  return recordSessionStream(deps, sessionId, parts, admitted.access, parsed.data.request);
}

async function messageParts(
  deps: V2SurfaceDeps,
  lastRequest: GuestItineraryRequest | undefined,
  message: SessionMessage,
): Promise<readonly SessionStreamPartV2[]> {
  const request = message.request ?? lastRequest;
  const body: V2StreamBody = {
    ...(request === undefined ? {} : { request }),
    ...(message.screenshots === undefined ? {} : { screenshots: message.screenshots }),
    ...(message.microBlocks === undefined ? {} : { microBlocks: message.microBlocks }),
  };
  return await buildStreamParts(body, (input) => planViaCatalog(deps.env, input, deps.requestId), deps.screenshots);
}

async function v2RecognizeResponse(request: Request, deps: V2SurfaceDeps): Promise<Response> {
  const authFailure = await authGate(deps);
  if (authFailure !== null) return authFailure;
  const parsed = await parseRequest(request, V2ScreenshotInputSchema, false, V2_MAX_SCREENSHOT_BODY_BYTES);
  if (!parsed.ok) return parsed.response;
  const count = screenshotCountOf(parsed.data);
  const candidates = parsed.data.candidates ?? await deps.screenshots.recognize(screenshotImagesOf(parsed.data, count));
  const part = buildScreenshotRecognitionPart(count, candidates);
  return Response.json({ candidates: part.candidates, clarification: part.clarification });
}

async function v2OutboxSyncResponse(request: Request, deps: V2SurfaceDeps): Promise<Response> {
  const parsed = await parseRequest(request, CheckInOutboxBatchRequestSchema, false);
  if (!parsed.ok) return parsed.response;
  const auth = await requestAuth(request, deps);
  if (!auth.ok) return auth.response;
  const result = await deps.checkIns.apply(parsed.data.deviceId, parsed.data.entries, auth.access);
  if (!result.ok) return accessDenialResponse(result.reason);
  return Response.json({ results: result.results });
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
  const body = parsed.data;
  const tokenDigest = await guestTokenDigestOf(request);
  if (tokenDigest === undefined) return rejection("forbidden", 403, "A valid guest token is required.");
  if (!await verifiesClaimOwnership(deps, body, tokenDigest, auth.userId)) {
    return rejection("forbidden", 403, "This guest device or session is not owned by this client.");
  }
  return await completeGuestClaim(deps, auth.userId, body, tokenDigest);
}

interface RequestedRouteSave {
  readonly title: string;
  readonly pointIds: readonly string[];
}

function requestedRouteSaveOf(body: GuestClaimBody): RequestedRouteSave | undefined {
  if (body.title === undefined || body.pointIds === undefined) return undefined;
  return { title: body.title, pointIds: body.pointIds };
}

async function completeGuestClaim(
  deps: V2SurfaceDeps, userId: string, body: GuestClaimBody, tokenDigest: string,
): Promise<Response> {
  const key = { userId, deviceId: body.deviceId, guestDraftId: body.guestDraftId ?? body.sessionId ?? body.deviceId };
  const existing = await deps.claims.lookup(key.userId, key.deviceId, key.guestDraftId);
  if (existing?.routePersisted === true) return replayPersistedClaim(deps, body, userId, tokenDigest, existing.claimedRouteId);
  return settleUnpersistedClaim(deps, body, key, tokenDigest, existing?.claimedRouteId);
}

async function replayPersistedClaim(
  deps: V2SurfaceDeps, body: GuestClaimBody, userId: string, tokenDigest: string, claimedRouteId: string,
): Promise<Response> {
  const ownership = await updateClaimOwnership(deps, body, userId, tokenDigest);
  return ownership.ok ? claimedRouteResponse(claimedRouteId) : ownership.response;
}

async function settleUnpersistedClaim(
  deps: V2SurfaceDeps,
  body: GuestClaimBody,
  key: V2GuestClaimKey,
  tokenDigest: string,
  placeholderId: string | undefined,
): Promise<Response> {
  const route = requestedRouteSaveOf(body);
  if (route === undefined) return claimMetadataOnly(deps, body, key, tokenDigest, placeholderId);
  if (deps.env.USERS === undefined) return routeServiceUnavailable();
  const ownership = await updateClaimOwnership(deps, body, key.userId, tokenDigest);
  if (!ownership.ok) return ownership.response;
  return persistAndRecordClaim(deps, deps.env.USERS, key, route);
}

async function claimMetadataOnly(
  deps: V2SurfaceDeps,
  body: GuestClaimBody,
  key: V2GuestClaimKey,
  tokenDigest: string,
  placeholderId: string | undefined,
): Promise<Response> {
  const ownership = await updateClaimOwnership(deps, body, key.userId, tokenDigest);
  if (!ownership.ok) return ownership.response;
  return recordClaimReceipt(deps, key, placeholderId ?? crypto.randomUUID(), false);
}

async function recordClaimReceipt(
  deps: V2SurfaceDeps, key: V2GuestClaimKey, claimedRouteId: string, routePersisted: boolean,
): Promise<Response> {
  const record = await deps.claims.claim({ ...key, claimedRouteId, routePersisted });
  return claimedRouteResponse(record.claimedRouteId);
}

async function persistAndRecordClaim(
  deps: V2SurfaceDeps, users: V2UsersBinding, key: V2GuestClaimKey, route: RequestedRouteSave,
): Promise<Response> {
  const request = await savedRouteRequest(key, route, deps.requestId);
  const persisted = await fetchPersistedRoute(users, request);
  if (!persisted.ok) return persisted.response;
  return recordClaimReceipt(deps, key, persisted.routeId, true);
}

async function verifiesClaimOwnership(
  deps: V2SurfaceDeps,
  body: GuestClaimBody,
  tokenDigest: string,
  userId: string,
): Promise<boolean> {
  const deviceVerdict = await deps.checkIns.verifyDevice(body.deviceId, tokenDigest, userId);
  if (deviceVerdict === "denied") return false;
  let sessionMatch = false;
  if (body.sessionId !== undefined) {
    const sessionVerdict = await deps.sessions.verifyOwner(body.sessionId, tokenDigest, userId);
    if (sessionVerdict !== "match") return false;
    sessionMatch = true;
  }
  return deviceVerdict === "match" || sessionMatch;
}

type OwnershipOutcome = { readonly ok: true } | { readonly ok: false; readonly response: Response };

async function updateClaimOwnership(
  deps: V2SurfaceDeps,
  body: GuestClaimBody,
  userId: string,
  tokenDigest: string,
): Promise<OwnershipOutcome> {
  try {
    if (body.sessionId !== undefined) await deps.sessions.claimOwner(body.sessionId, userId);
    await deps.checkIns.claimDevice(body.deviceId, userId, tokenDigest);
    return { ok: true };
  } catch (error: unknown) {
    if (error instanceof V2ClaimConflictError) {
      return { ok: false, response: rejection("forbidden", 403, "This guest resource belongs to another account.") };
    }
    if (error instanceof V2ClaimStorageError && error.status === 503) {
      return { ok: false, response: rejection("upstream_unavailable", 503, "The guest claim could not be completed.") };
    }
    return { ok: false, response: rejection("upstream_unavailable", 502, "The guest claim could not be completed.") };
  }
}

type PersistRouteOutcome =
  | { readonly ok: true; readonly routeId: string }
  | { readonly ok: false; readonly response: Response };

function savedRouteHeaders(userId: string, keyDigest: string | undefined, requestId: string | undefined): Headers {
  const headers = new Headers({
    "Content-Type": "application/json",
    "X-User-Id": userId,
    "X-User-Type": "human",
    "Idempotency-Key": `claim-${keyDigest?.slice(0, 32) ?? "route"}`,
  });
  if (requestId !== undefined) headers.set("X-Request-Id", requestId);
  return headers;
}

async function savedRouteRequest(
  key: V2GuestClaimKey,
  route: RequestedRouteSave,
  requestId: string | undefined,
): Promise<Request> {
  const keyDigest = await digestGuestToken(JSON.stringify([key.userId, key.deviceId, key.guestDraftId]));
  const headers = savedRouteHeaders(key.userId, keyDigest, requestId);
  const body = JSON.stringify({ title: route.title, point_ids: [...route.pointIds], status: "saved" });
  return new Request("https://users.internal/v1/users/saved-routes", { method: "POST", headers, body });
}

async function fetchPersistedRoute(users: V2UsersBinding, request: Request): Promise<PersistRouteOutcome> {
  try {
    const response = await users.fetch(request);
    if (!response.ok) return { ok: false, response: routePersistenceFailed() };
    const parsed = SavedRoute.safeParse(await response.json());
    return parsed.success ? { ok: true, routeId: parsed.data.id } : { ok: false, response: routePersistenceFailed() };
  } catch {
    return { ok: false, response: routePersistenceFailed() };
  }
}

function claimedRouteResponse(claimedRouteId: string): Response {
  return Response.json({ claimedRouteId });
}

function routeServiceUnavailable(): Response {
  return rejection("upstream_unavailable", 503, "The saved route service is unavailable.");
}

function routePersistenceFailed(): Response {
  return rejection("upstream_unavailable", 502, "The saved route could not be persisted.");
}

async function authGate(deps: V2SurfaceDeps): Promise<Response | null> {
  const auth = await deps.authenticate();
  if (auth.ok || auth.reason === "absent") return null;
  return rejectedAuth(deps, auth);
}

function rejectedAuth(deps: V2SurfaceDeps, auth: V2AuthFailure): Response {
  if (deps.rejectAuth !== undefined) return deps.rejectAuth(auth);
  if (auth.reason === "unverifiable") return rejection("verification_unavailable", 503, "Credentials could not be verified right now. Please retry; do not discard them.");
  return rejection("unauthorized", 401, "Valid credentials required.");
}

function accessDenialResponse(reason: "unauthenticated" | "forbidden"): Response {
  if (reason === "unauthenticated") return rejection("unauthorized", 401, "Valid credentials required.");
  return rejection("forbidden", 403, "This guest resource belongs to another client.");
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

function expiredSwapResponse(): Response {
  return Response.json(SwapStopResponseSchema.parse({ outcome: "rejected", reason: "session_expired" }));
}

async function parseRequest<T>(
  request: Request,
  schema: z.ZodType<T>,
  allowEmpty: boolean,
  maxBytes: number = V2_MAX_BODY_BYTES,
): Promise<ParseResult<T>> {
  if (declaredBodyTooLarge(request, maxBytes)) return { ok: false, response: bodyTooLargeResponse() };
  const probe = await readBoundedBody(request, maxBytes);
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
