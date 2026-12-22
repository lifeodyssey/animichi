/**
 * Edge HTTP WorkbenchGatewayPort adapter: oRPC/JSON v2 planning, swap, the
 * contract-validated SSE Session stream, screenshot recognition, saved-route
 * CRUD over the Users contract, outbox sync, auth status and deferred claim.
 */

import { z } from "zod";
import {
  defaultGuestTokenStorage,
  readGuestToken,
  writeGuestToken,
  type GuestTokenStorage,
} from "../../lib/guest-token-storage";
import {
  ItineraryDraftPartSchema,
  ListSavedRoutesResult,
  MAX_ITINERARY_POINTS,
  RecognizedPointSchema,
  SavedRoute,
  SessionStreamPartV2Schema,
  SwapStopResponseSchema,
  type CheckInOutboxBatchRequest,
  type GuestItineraryRequest,
  type ItineraryDraftPart,
  type RecognizedPoint,
  type SavedRoute as SavedRouteDto,
  type SessionStreamPartV2,
  type SwapStopRequest,
  type SwapStopResponse,
} from "@animichi/contract";
import type {
  AuthStatusView,
  CheckInOutboxSyncResult,
  SavedRouteSummary,
  ScreenshotRecognitionResult,
  SessionStreamTransport,
  WorkbenchGatewayPort,
} from "../ports";
import { clearTurnstileToken } from "../../lib/turnstile/token-store";
import {
  agentChatBody, agentErrorCode, agentFailurePart, agentStreamState, framePayload, nextTurnId, translateChunk,
} from "./chat-stream-adapter";

const PLAN_PATH = "/v1/v2/itinerary/plan";
const SWAP_PATH = "/v1/v2/itinerary/swap";
const RECOGNIZE_PATH = "/v1/v2/screenshots/recognize";
const OUTBOX_SYNC_PATH = "/v1/v2/check-in-outbox/sync";
const AUTH_STATUS_PATH = "/v1/v2/auth/status";
const GUEST_CLAIM_PATH = "/v1/v2/guest/claim";
const SAVED_ROUTES_PATH = "/v1/users/saved-routes";
export const GUEST_TOKEN_HEADER = "X-Animichi-Guest-Token";
export const GUEST_TOKEN_STORAGE_KEY = "animichi.v2.guestToken";
export const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;
const MAX_SCREENSHOT_DATA_CHARS = Math.ceil(MAX_SCREENSHOT_BYTES / 3) * 4;
/** Mirrors the edge's V2_MAX_SCREENSHOT_BODY_BYTES per-request JSON budget. */
export const MAX_RECOGNIZE_REQUEST_BYTES = MAX_SCREENSHOT_DATA_CHARS + 128 * 1024;
const RECOGNIZE_ENVELOPE_BYTES = new TextEncoder().encode(JSON.stringify({ screenshots: [] })).byteLength;
const BASE64_CHUNK_BYTES = 0x2000;

/** Raised when a v2 transport answers with a non-2xx status; carries the envelope fields. */
export class EdgeHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly retryAfterSeconds?: number,
    readonly serverMessage?: string,
  ) {
    super(message);
    this.name = "EdgeHttpError";
  }
}

/** Raised before upload when a screenshot exceeds the documented 5 MiB ceiling. */
export class ScreenshotTooLargeError extends Error {
  readonly byteLength: number;
  readonly maxBytes: number;

  constructor(byteLength: number) {
    super(`Screenshot is ${String(byteLength)} bytes; the maximum is ${String(MAX_SCREENSHOT_BYTES)}`);
    this.name = "ScreenshotTooLargeError";
    this.byteLength = byteLength;
    this.maxBytes = MAX_SCREENSHOT_BYTES;
  }
}

const AuthStatusViewSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending") }),
  z.object({ status: z.literal("signed_out") }),
  z.object({ status: z.literal("signed_in"), accountId: z.string() }),
]);
const RecognitionResultSchema = z.object({
  candidates: z.array(RecognizedPointSchema),
  clarification: z.string().optional(),
}).strict();
const OutboxEntryResultSchema = z.object({
  entryId: z.string().min(1),
  status: z.enum(["accepted", "already_applied", "failed"]),
  reason: z.string().optional(),
}).strict();
const OutboxSyncResultSchema = z.object({ results: z.array(OutboxEntryResultSchema) }).strict();
const ErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    retry_after_seconds: z.number(),
  }).partial().optional(),
});

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type HeaderSource = () => Promise<Readonly<Record<string, string>>> | Readonly<Record<string, string>>;

export type { GuestTokenStorage };

export type ChatHeaderSource = (offer: { readonly sessionId: string; readonly turnId: string }) => Promise<Readonly<Record<string, string>>> | Readonly<Record<string, string>>;

export interface EdgeHttpWorkbenchOptions {
  readonly baseUrl?: string;
  readonly fetchImpl?: FetchLike;
  readonly headers?: HeaderSource;
  /* How visitor text turns reach the edge: "v2" posts to the session
   * message door (the shape the handleV2Request doubles pin); "agent" posts
   * to the real production agent tier `POST /v1/chat` — the fox that
   * answers — and translates its UIMessage stream into v2 stream parts.
   * Production wires "agent"; unit doubles keep the default. */
  readonly chatMode?: "agent" | "v2";
  /** The extra headers a `POST /v1/chat` turn rides: bearer, BYOK, Turnstile,
   * locale and the Session offer — the same ladder the v1 chat page sent. */
  readonly chatHeaders?: ChatHeaderSource;
  /** Injectable capability token; a cryptographically random one is minted otherwise. */
  readonly guestToken?: string;
  /** Injectable guest-token storage; null keeps the token in memory only. */
  readonly storage?: GuestTokenStorage | null;
}

interface GatewayContext {
  readonly baseUrl: string | undefined;
  readonly fetch: FetchLike;
  readonly headers: HeaderSource | undefined;
  readonly guestToken: string;
  readonly chatMode: "agent" | "v2";
  readonly chatHeaders: ChatHeaderSource | undefined;
}

interface ScreenshotPayload {
  readonly mediaType: string;
  readonly byteLength: number;
  readonly dataBase64: string;
}

/** Create the production edge gateway adapter. */
export function createEdgeHttpWorkbenchGateway(options: EdgeHttpWorkbenchOptions = {}): WorkbenchGatewayPort {
  return new EdgeHttpWorkbenchGateway({
    baseUrl: options.baseUrl,
    fetch: options.fetchImpl ?? defaultFetch,
    headers: options.headers,
    guestToken: resolveGuestToken(options),
    chatMode: options.chatMode ?? "v2",
    chatHeaders: options.chatHeaders,
  });
}

class EdgeHttpWorkbenchGateway implements WorkbenchGatewayPort {
  private readonly ctx: GatewayContext;
  private readonly draftPoints = new Map<string, readonly string[]>();
  private lastRequest: GuestItineraryRequest | undefined;
  private lastSessionId: string | undefined;
  private lastDraftId: string | undefined;

  constructor(ctx: GatewayContext) {
    this.ctx = ctx;
  }

  async planGuestItinerary(request: GuestItineraryRequest, sessionId?: string): Promise<ItineraryDraftPart> {
    const draft = sessionId === undefined ? await this.planStandalone(request) : await this.planSessionScoped(request, sessionId);
    this.draftPoints.set(draft.draftId, uniqueIds(request.pointIds));
    this.lastRequest = request;
    this.lastDraftId = draft.draftId;
    return draft;
  }

  /* The standalone door plans without a session — the shape every existing
   * caller and the conformance tests pin — while the session-scoped stream
   * plans AND records the draft against the session in one atomic write, so
   * a swap that lands before any other turn still finds a stored draft. */
  private async planStandalone(request: GuestItineraryRequest): Promise<ItineraryDraftPart> {
    return jsonRequest(this.ctx, PLAN_PATH, "POST", request, ItineraryDraftPartSchema);
  }

  private async planSessionScoped(request: GuestItineraryRequest, sessionId: string, signal?: AbortSignal): Promise<ItineraryDraftPart> {
    const path = sessionPath(sessionId, "/stream");
    const response = await gatewayFetch(this.ctx, path, withSignal(jsonInit("POST", { request }, {}), signal));
    if (!response.ok) throw await errorForResponse(response, `POST ${path}`);
    const draft = await this.readPlanDraft(response, sessionId, signal);
    this.lastSessionId = sessionId;
    return draft;
  }

  /* The stream plans first and errors in-band: a session_error part is the
   * edge's typed refusal of the same turn the status code would have been,
   * surfaced through the same EdgeHttpError the rest of the adapter throws. */
  private async readPlanDraft(response: Response, sessionId: string, signal?: AbortSignal): Promise<ItineraryDraftPart> {
    const body = responseBody(response);
    if (body === null) throw new Error(`POST ${sessionPath(sessionId, "/stream")} answered without a stream`);
    for await (const part of sseParts(body, signal ?? NEVER_ABORTED)) {
      if (part.type === "session_error") throw new EdgeHttpError(part.message, 200, part.code);
      if (part.type === "itinerary_draft") return part;
    }
    throw new Error(`POST ${sessionPath(sessionId, "/stream")} answered without a draft part`);
  }

  swapStop(request: SwapStopRequest): Promise<SwapStopResponse> {
    return jsonRequest(this.ctx, SWAP_PATH, "POST", request, SwapStopResponseSchema);
  }

  async openSessionStream(sessionId: string, signal?: AbortSignal): Promise<SessionStreamTransport> {
    const controller = new AbortController();
    const unlink = linkAbort(signal, controller);
    const response = await this.openReplay(sessionId, controller.signal, unlink);
    this.lastSessionId = sessionId;
    const queue = new PartQueue();
    controller.signal.addEventListener("abort", () => { queue.close(); }, { once: true });
    this.startPump(response, controller.signal, queue);
    return this.streamFor(sessionId, controller, unlink, queue);
  }

  private async openReplay(sessionId: string, signal: AbortSignal, unlink: () => void): Promise<Response> {
    const path = sessionPath(sessionId, "/stream");
    const response = await gatewayFetch(this.ctx, path, { method: "GET", signal });
    if (!response.ok) {
      unlink();
      throw await errorForResponse(response, `GET ${path}`);
    }
    return response;
  }

  private startPump(response: Response, signal: AbortSignal, queue: PartQueue): void {
    const body = responseBody(response);
    if (body !== null) void this.pumpInto(body, signal, queue);
  }

  private streamFor(
    sessionId: string, controller: AbortController, unlink: () => void, queue: PartQueue,
  ): SessionStreamTransport {
    return {
      parts: queue,
      send: (text) => this.sendMessage(sessionId, text, controller.signal, queue),
      close: () => { queue.close(); controller.abort(); unlink(); },
    };
  }

  async recognizeScreenshots(images: readonly Blob[]): Promise<ScreenshotRecognitionResult> {
    if (images.length === 0) return { candidates: [], clarification: UNRECOGNIZED_CLARIFICATION };
    const batches = batchScreenshotPayloads(await screenshotPayloads(images));
    return await this.recognizeBatches(batches);
  }

  private async recognizeBatches(batches: readonly ScreenshotPayload[][]): Promise<ScreenshotRecognitionResult> {
    const candidates: RecognizedPoint[] = [];
    let clarification: string | undefined;
    for (const batch of batches) {
      const parsed = await jsonRequest(this.ctx, RECOGNIZE_PATH, "POST", { screenshots: batch }, RecognitionResultSchema);
      candidates.push(...parsed.candidates);
      clarification ??= parsed.clarification;
    }
    return mergedRecognition(candidates, clarification);
  }

  async saveRoute(draftId: string, title: string, pointIds?: readonly string[], signal?: AbortSignal): Promise<SavedRouteSummary> {
    const ids = resolvedPointIds(pointIds, this.draftPoints.get(draftId));
    const saved = await saveRouteRequest(this.ctx, draftId, title, ids, signal);
    return summaryOf(saved);
  }

  async listSavedRoutes(): Promise<readonly SavedRouteSummary[]> {
    const parsed = await jsonRequest(this.ctx, SAVED_ROUTES_PATH, "GET", undefined, ListSavedRoutesResult);
    return parsed.saved_routes.map(summaryOf);
  }

  async deleteSavedRoute(routeId: string): Promise<void> {
    const response = await gatewayFetch(this.ctx, `${SAVED_ROUTES_PATH}/${encodeURIComponent(routeId)}`, { method: "DELETE" });
    await ensureOk(response, `DELETE ${SAVED_ROUTES_PATH}`);
  }

  syncCheckInOutbox(batch: CheckInOutboxBatchRequest, signal?: AbortSignal): Promise<CheckInOutboxSyncResult> {
    return jsonRequest(this.ctx, OUTBOX_SYNC_PATH, "POST", batch, OutboxSyncResultSchema, {}, signal);
  }

  async readAuthStatus(): Promise<AuthStatusView> {
    return await jsonRequest(this.ctx, AUTH_STATUS_PATH, "GET", undefined, AuthStatusViewSchema);
  }

  claimGuestDraft(deviceId: string, signal?: AbortSignal): Promise<void> {
    return postNoContent(this.ctx, GUEST_CLAIM_PATH, this.claimBody(deviceId), signal);
  }

  private claimBody(deviceId: string): Record<string, unknown> {
    return {
      deviceId,
      ...(this.lastSessionId === undefined ? {} : { sessionId: this.lastSessionId }),
      ...(this.lastDraftId === undefined ? {} : { guestDraftId: this.lastDraftId }),
    };
  }

  private messageBody(text: string): Record<string, unknown> {
    return this.lastRequest === undefined ? { text } : { text, request: this.lastRequest };
  }

  private async pumpInto(body: ReadableStream<Uint8Array>, signal: AbortSignal, queue: PartQueue): Promise<void> {
    try {
      await this.pushAll(body, signal, queue);
    } catch {
      // Replay ended abnormally; the live queue stays open until close/expiry.
    }
  }

  private async sendMessage(sessionId: string, text: string, signal: AbortSignal, queue: PartQueue): Promise<void> {
    if (this.ctx.chatMode === "agent") return this.sendAgentMessage(sessionId, text, signal, queue);
    const response = await this.postMessage(sessionId, text, signal);
    const body = responseBody(response);
    if (body !== null) await this.pushAll(body, signal, queue);
  }

  /* The production turn: one POST to the native agent tier, whose SSE answer
   * IS the fox's reply — tool stages, streaming text and the final answer
   * envelope — translated part by part into the same queue the replay lane
   * feeds, so the Session cannot tell which transport carried them. */
  private async sendAgentMessage(sessionId: string, text: string, signal: AbortSignal, queue: PartQueue): Promise<void> {
    const turnId = nextTurnId();
    const response = await this.postAgentChat(sessionId, text, turnId, signal);
    if (!response.ok) return this.failAgentTurn(response, queue);
    const body = responseBody(response);
    if (body !== null) await this.pumpAgentStream(sessionId, turnId, body, signal, queue);
  }

  private async postAgentChat(sessionId: string, text: string, turnId: string, signal: AbortSignal): Promise<Response> {
    const extra = this.ctx.chatHeaders === undefined ? {} : { ...await this.ctx.chatHeaders({ sessionId, turnId }) };
    const body = agentChatBody(sessionId, `user-${turnId}`, text);
    return gatewayFetch(this.ctx, "/v1/chat", withSignal(jsonInit("POST", body, extra), signal));
  }

  /* A refused turn is not an exception up the send chain — it is the same
   * typed in-band failure the stream itself would have carried, so the
   * Session's guidance copy and retry posture treat every failure alike. */
  private async failAgentTurn(response: Response, queue: PartQueue): Promise<void> {
    const envelope = await readErrorEnvelope(response);
    /* A Turnstile refusal burns the held token: siteverify accepts a token
     * exactly once, so retrying on the same one would loop the same 403 —
     * the widget re-arms on the cleared store and the retry waits for the
     * fresh solve instead. */
    if (envelope.code === "turnstile_required" || envelope.code === "turnstile_failed") clearTurnstileToken();
    queue.push({ type: "session_error", code: agentErrorCode(response.status, envelope.code), message: envelope.message ?? String(response.status), retryable: true });
  }

  private async pumpAgentStream(sessionId: string, turnId: string, body: ReadableStream<Uint8Array>, signal: AbortSignal, queue: PartQueue): Promise<void> {
    const state = agentStreamState();
    for await (const frame of sseFrames(body, signal)) {
      if (signal.aborted) return;
      await this.applyAgentFrame(sessionId, turnId, signal, state, frame, queue);
    }
  }

  private async applyAgentFrame(sessionId: string, turnId: string, signal: AbortSignal, state: ReturnType<typeof agentStreamState>, frame: string, queue: PartQueue): Promise<void> {
    const payload = framePayload(frame);
    if (payload === undefined) return;
    for (const event of translateChunk(state, payload)) await this.applyAgentEvent(sessionId, turnId, signal, event, queue);
  }

  /* The wire's answer id is the fixed literal "response" — within one turn
   * that merges streaming updates into one bubble, but across turns it
   * would REPLACE the previous answer instead of appending the new one.
   * Prefixing with this send's turn id namespaces the bubble per turn:
   * in-turn updates merge, cross-turn answers append. */
  private async applyAgentEvent(sessionId: string, turnId: string, signal: AbortSignal, event: ReturnType<typeof translateChunk>[number], queue: PartQueue): Promise<void> {
    if (event.type === "assistant") queue.push({ type: "assistant_message", messageId: `${turnId}/${event.messageId}`, text: event.text });
    else if (event.type === "stage") queue.push({ type: "fox_stage", stage: event.stage });
    else if (event.type === "clarify") queue.push({ type: "micro_block", block: { kind: "ClarifyChoiceChips", question: event.question, choices: [...event.choices] } });
    else if (event.type === "itinerary") await this.planInto(sessionId, event.pointIds, signal, queue);
    else queue.push(agentFailurePart(event.message));
  }

  /* The agent names the Points, the session-scoped door plans them: the draft
   * AND its recording land atomically, so Swap and Save light up on the same
   * session the fox just planned. The turn's own abort signal governs both
   * the POST and the response pump: closing the transport mid-plan stops the
   * read instead of leaking a detached pump into a closed queue. */
  private async planInto(sessionId: string, pointIds: readonly string[], signal: AbortSignal, queue: PartQueue): Promise<void> {
    const response = await gatewayFetch(this.ctx, sessionPath(sessionId, "/stream"), withSignal(jsonInit("POST", { request: { pointIds: [...pointIds] } }, {}), signal));
    if (!response.ok) { queue.push(agentFailurePart(`planning answered ${String(response.status)}`)); return; }
    const body = responseBody(response);
    if (body !== null) await this.pushAll(body, signal, queue);
  }

  private async postMessage(sessionId: string, text: string, signal: AbortSignal): Promise<Response> {
    const path = sessionPath(sessionId, "/messages");
    const response = await gatewayFetch(this.ctx, path, withSignal(jsonInit("POST", this.messageBody(text), {}), signal));
    if (!response.ok) throw await errorForResponse(response, `POST ${path}`);
    return response;
  }

  private async pushAll(body: ReadableStream<Uint8Array>, signal: AbortSignal, queue: PartQueue): Promise<void> {
    for await (const part of sseParts(body, signal)) {
      if (signal.aborted) return;
      this.acceptPart(part, queue);
    }
  }

  private acceptPart(part: SessionStreamPartV2, queue: PartQueue): void {
    if (part.type === "itinerary_draft") {
      this.draftPoints.set(part.draftId, draftPointIds(part));
      this.lastDraftId = part.draftId;
    }
    queue.push(part);
    if (part.type === "session_error" && part.code === "session_expired") queue.close();
  }
}

class PartQueue implements AsyncIterable<SessionStreamPartV2> {
  private readonly values: SessionStreamPartV2[] = [];
  private readonly waiters: ((result: IteratorResult<SessionStreamPartV2>) => void)[] = [];
  private closed = false;

  push(part: SessionStreamPartV2): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter === undefined) this.values.push(part);
    else waiter({ done: false, value: part });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) waiter({ done: true, value: undefined });
  }

  [Symbol.asyncIterator](): AsyncIterator<SessionStreamPartV2> {
    return {
      next: () => this.nextPart(),
      return: () => Promise.resolve({ done: true, value: undefined }),
    };
  }

  private nextPart(): Promise<IteratorResult<SessionStreamPartV2>> {
    const value = this.values.shift();
    if (value !== undefined) return Promise.resolve({ done: false, value });
    if (this.closed) return Promise.resolve({ done: true, value: undefined });
    return new Promise((resolve) => { this.waiters.push(resolve); });
  }
}

function createGuestToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function resolveGuestToken(options: EdgeHttpWorkbenchOptions): string {
  if (options.guestToken !== undefined) return options.guestToken;
  const storage = options.storage === undefined ? defaultGuestTokenStorage() : options.storage;
  const stored = readGuestToken(storage, GUEST_TOKEN_STORAGE_KEY);
  if (stored !== undefined) return stored;
  const created = createGuestToken();
  writeGuestToken(storage, GUEST_TOKEN_STORAGE_KEY, created);
  return created;
}

function defaultFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return fetch(input, init);
}

function responseBody(response: Response): ReadableStream<Uint8Array> | null {
  return response.body;
}

const UNRECOGNIZED_CLARIFICATION = "I could not identify a Point in that screenshot. Which Bangumi or scene is it?";

/* The default read posture: callers that carry no cancellation semantics
 * read to completion — one shared never-aborting signal instead of a fresh
 * AbortController per call, which allocated a controller nobody could fire. */
const NEVER_ABORTED = new AbortController().signal;

function uniqueIds(ids: readonly string[]): string[] {
  return [...new Set(ids)].slice(0, MAX_ITINERARY_POINTS);
}

function resolvedPointIds(explicit: readonly string[] | undefined, recorded: readonly string[] | undefined): readonly string[] {
  const ids = uniqueIds(explicit ?? recorded ?? []);
  if (ids.length === 0) throw new RangeError("saveRoute requires at least one point ID");
  return ids;
}

function draftPointIds(draft: ItineraryDraftPart): string[] {
  return uniqueIds(draft.stops.flatMap((stop) => stop.group.points.map((point) => point.id)));
}

function summaryOf(saved: SavedRouteDto): SavedRouteSummary {
  return { routeId: saved.id, title: saved.title, pointCount: saved.point_ids.length, updatedAt: saved.updated_at };
}

/** Swap-safe retry key: the same session/title/ordered points dedupes; changed points never collide. */
export function saveRouteIdempotencyKey(sessionId: string, title: string, pointIds: readonly string[]): string {
  return `route-${fnv1a64(JSON.stringify({ v: 1, sessionId, title, pointIds: [...pointIds] }))}`;
}

function saveRouteRequest(
  ctx: GatewayContext, sessionId: string, title: string, pointIds: readonly string[], signal?: AbortSignal,
): Promise<SavedRouteDto> {
  const body = { title, point_ids: [...pointIds] };
  const headers = { "Idempotency-Key": saveRouteIdempotencyKey(sessionId, title, pointIds) };
  return jsonRequest(ctx, SAVED_ROUTES_PATH, "POST", body, SavedRoute, headers, signal);
}

function fnv1a64(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= BigInt(input.charCodeAt(index));
    hash = (hash * prime) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
}

function sessionPath(sessionId: string, suffix: string): string {
  return `/v1/v2/sessions/${encodeURIComponent(sessionId)}${suffix}`;
}

function resolveUrl(baseUrl: string | undefined, path: string): string {
  if (baseUrl === undefined || baseUrl === "") return path;
  return new URL(path, baseUrl).toString();
}

async function resolveHeaders(source: HeaderSource | undefined): Promise<Record<string, string>> {
  if (source === undefined) return {};
  const value = await source();
  return { ...value };
}

async function gatewayFetch(ctx: GatewayContext, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(await resolveHeaders(ctx.headers));
  if (path.startsWith("/v1/v2/")) headers.set(GUEST_TOKEN_HEADER, ctx.guestToken);
  for (const [name, value] of new Headers(init.headers)) headers.set(name, value);
  return ctx.fetch(resolveUrl(ctx.baseUrl, path), { ...init, headers });
}

async function jsonRequest<T>(
  ctx: GatewayContext, path: string, method: string, body: unknown, schema: z.ZodType<T>,
  extraHeaders: Readonly<Record<string, string>> = {}, signal?: AbortSignal,
): Promise<T> {
  const response = await gatewayFetch(ctx, path, withSignal(jsonInit(method, body, extraHeaders), signal));
  await ensureOk(response, `${method} ${path}`);
  const parsed = schema.safeParse(await response.json());
  if (!parsed.success) throw new Error(`Invalid response from ${method} ${path}`);
  return parsed.data;
}

function jsonInit(method: string, body: unknown, extraHeaders: Readonly<Record<string, string>>): RequestInit {
  if (body === undefined) return { method, headers: { ...extraHeaders } };
  return { method, headers: { "Content-Type": "application/json", ...extraHeaders }, body: JSON.stringify(body) };
}

function withSignal(init: RequestInit, signal: AbortSignal | undefined): RequestInit {
  return signal === undefined ? init : { ...init, signal };
}

async function postNoContent(ctx: GatewayContext, path: string, body: unknown, signal?: AbortSignal): Promise<void> {
  const response = await gatewayFetch(ctx, path, withSignal(jsonInit("POST", body, {}), signal));
  await ensureOk(response, `POST ${path}`);
}

async function ensureOk(response: Response, label: string): Promise<void> {
  if (!response.ok) throw await errorForResponse(response, label);
}

async function errorForResponse(response: Response, label: string): Promise<EdgeHttpError> {
  const body = await readErrorEnvelope(response);
  return new EdgeHttpError(
    `${label} answered ${String(response.status)}`,
    response.status,
    body.code,
    retryAfterOf(response, body.retryAfterSeconds),
    body.message,
  );
}

interface ErrorEnvelope {
  readonly code?: string;
  readonly message?: string;
  readonly retryAfterSeconds?: number;
}

async function readErrorEnvelope(response: Response): Promise<ErrorEnvelope> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {};
  }
  return envelopeOf(payload);
}

function envelopeOf(payload: unknown): ErrorEnvelope {
  const parsed = ErrorEnvelopeSchema.safeParse(payload);
  if (!parsed.success || parsed.data.error === undefined) return {};
  const { code, message, retry_after_seconds } = parsed.data.error;
  return {
    ...(code === undefined ? {} : { code }),
    ...(message === undefined ? {} : { message }),
    ...(retry_after_seconds === undefined ? {} : { retryAfterSeconds: retry_after_seconds }),
  };
}

function retryAfterOf(response: Response, bodyValue: number | undefined): number | undefined {
  if (bodyValue !== undefined) return bodyValue;
  const header = response.headers.get("Retry-After");
  if (header === null) return undefined;
  const parsed = Number.parseInt(header, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function linkAbort(signal: AbortSignal | undefined, controller: AbortController): () => void {
  if (signal === undefined) return () => undefined;
  const abort = (): void => { controller.abort(); };
  if (signal.aborted) { abort(); return () => undefined; }
  signal.addEventListener("abort", abort, { once: true });
  return () => { signal.removeEventListener("abort", abort); };
}

async function* sseParts(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<SessionStreamPartV2> {
  for await (const frame of sseFrames(body, signal)) {
    const part = parseSsePart(frame);
    if (part !== undefined) yield part;
  }
}

async function* sseFrames(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<string> {
  const decoder = new SseDecoder(body);
  for (let frame = await decoder.next(); frame !== undefined; frame = await decoder.next()) {
    if (signal.aborted) return;
    yield frame;
  }
}

class SseDecoder {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly decoder = new TextDecoder();
  private readonly frames: string[] = [];
  private buffer = "";
  private finished = false;

  constructor(body: ReadableStream<Uint8Array>) {
    this.reader = body.getReader();
  }

  async next(): Promise<string | undefined> {
    for (;;) {
      const pending = this.frames.shift();
      if (pending !== undefined) return pending;
      if (this.finished) return undefined;
      await this.readChunk();
    }
  }

  private async readChunk(): Promise<void> {
    const chunk = await nextChunk(this.reader);
    if (chunk === undefined) {
      this.finishDecoding();
      return;
    }
    this.pushDecoded(this.decoder.decode(chunk, { stream: true }));
  }

  private pushDecoded(text: string): void {
    const split = splitFrames(this.buffer + text);
    this.buffer = split.rest;
    this.frames.push(...split.frames);
  }

  private finishDecoding(): void {
    this.finished = true;
    this.pushDecoded(this.decoder.decode());
    const trailing = this.buffer.trim();
    this.buffer = "";
    if (trailing !== "") this.frames.push(trailing);
  }
}

async function nextChunk(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<Uint8Array | undefined> {
  try {
    const chunk = await reader.read();
    return chunk.done ? undefined : chunk.value;
  } catch {
    return undefined;
  }
}

function splitFrames(text: string): { readonly frames: string[]; readonly rest: string } {
  const pieces = text.replace(/\r\n/g, "\n").split("\n\n");
  const rest = pieces.pop() ?? "";
  return { frames: pieces, rest };
}

function parseSsePart(frame: string): SessionStreamPartV2 | undefined {
  const payload = ssePayload(frame);
  if (payload === undefined) return undefined;
  try {
    const parsed = SessionStreamPartV2Schema.safeParse(JSON.parse(payload));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function ssePayload(frame: string): string | undefined {
  const payload = frame.split("\n").filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart()).join("\n");
  return payload === "" ? undefined : payload;
}

async function screenshotPayloads(images: readonly Blob[]): Promise<readonly ScreenshotPayload[]> {
  return await Promise.all(images.slice(0, MAX_ITINERARY_POINTS).map(toScreenshotPayload));
}

interface BatchState {
  readonly batches: ScreenshotPayload[][];
  current: ScreenshotPayload[];
  bytes: number;
}

function batchScreenshotPayloads(payloads: readonly ScreenshotPayload[]): ScreenshotPayload[][] {
  const encoder = new TextEncoder();
  const state: BatchState = { batches: [], current: [], bytes: RECOGNIZE_ENVELOPE_BYTES };
  for (const payload of payloads) pushPayload(state, encoder, payload);
  if (state.current.length > 0) state.batches.push(state.current);
  return state.batches;
}

function pushPayload(state: BatchState, encoder: TextEncoder, payload: ScreenshotPayload): void {
  const itemBytes = encoder.encode(JSON.stringify(payload)).byteLength;
  const separator = state.current.length === 0 ? 0 : 1;
  if (state.current.length > 0 && state.bytes + separator + itemBytes > MAX_RECOGNIZE_REQUEST_BYTES) closeBatch(state);
  state.bytes += (state.current.length === 0 ? 0 : 1) + itemBytes;
  state.current.push(payload);
}

function closeBatch(state: BatchState): void {
  state.batches.push(state.current);
  state.current = [];
  state.bytes = RECOGNIZE_ENVELOPE_BYTES;
}

function mergedRecognition(
  candidates: readonly RecognizedPoint[], clarification: string | undefined,
): ScreenshotRecognitionResult {
  const kept = candidates.slice(0, MAX_ITINERARY_POINTS);
  const merged = kept.length > 0 ? undefined : clarification ?? UNRECOGNIZED_CLARIFICATION;
  return { candidates: kept, clarification: merged };
}

async function toScreenshotPayload(image: Blob): Promise<ScreenshotPayload> {
  if (image.size > MAX_SCREENSHOT_BYTES) throw new ScreenshotTooLargeError(image.size);
  const bytes = new Uint8Array(await image.arrayBuffer());
  const mediaType = image.type === "" ? "application/octet-stream" : image.type;
  return { mediaType, byteLength: bytes.byteLength, dataBase64: encodeBase64(bytes) };
}

function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_BYTES) {
    parts.push(String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK_BYTES)));
  }
  return btoa(parts.join(""));
}
