/**
 * Edge HTTP WorkbenchGatewayPort adapter: oRPC/JSON v2 planning, swap, the
 * contract-validated SSE Session stream, screenshot recognition, saved-route
 * CRUD over the Users contract, outbox sync, auth status and deferred claim.
 */

import { z } from "zod";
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

const PLAN_PATH = "/v1/v2/itinerary/plan";
const SWAP_PATH = "/v1/v2/itinerary/swap";
const RECOGNIZE_PATH = "/v1/v2/screenshots/recognize";
const OUTBOX_SYNC_PATH = "/v1/v2/check-in-outbox/sync";
const AUTH_STATUS_PATH = "/v1/v2/auth/status";
const GUEST_CLAIM_PATH = "/v1/v2/guest/claim";
const SAVED_ROUTES_PATH = "/v1/users/saved-routes";
const MAX_SCREENSHOT_SAMPLE_BYTES = 512;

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

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type HeaderSource = () => Promise<Readonly<Record<string, string>>> | Readonly<Record<string, string>>;

export interface EdgeHttpWorkbenchOptions {
  readonly baseUrl?: string;
  readonly fetchImpl?: FetchLike;
  readonly headers?: HeaderSource;
}

interface GatewayContext {
  readonly baseUrl: string | undefined;
  readonly fetch: FetchLike;
  readonly headers: HeaderSource | undefined;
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
  });
}

class EdgeHttpWorkbenchGateway implements WorkbenchGatewayPort {
  private readonly ctx: GatewayContext;
  private readonly draftPoints = new Map<string, readonly string[]>();
  private lastRequest: GuestItineraryRequest | undefined;

  constructor(ctx: GatewayContext) {
    this.ctx = ctx;
  }

  async planGuestItinerary(request: GuestItineraryRequest): Promise<ItineraryDraftPart> {
    const draft = await jsonRequest(this.ctx, PLAN_PATH, "POST", request, ItineraryDraftPartSchema);
    this.draftPoints.set(draft.draftId, uniqueIds(request.pointIds));
    this.lastRequest = request;
    return draft;
  }

  swapStop(request: SwapStopRequest): Promise<SwapStopResponse> {
    return jsonRequest(this.ctx, SWAP_PATH, "POST", request, SwapStopResponseSchema);
  }

  async openSessionStream(sessionId: string, signal?: AbortSignal): Promise<SessionStreamTransport> {
    const controller = new AbortController();
    const unlink = linkAbort(signal, controller);
    const response = await gatewayFetch(this.ctx, sessionPath(sessionId, "/stream"), { signal: controller.signal });
    if (response.ok) return this.streamFor(sessionId, response, controller, unlink);
    unlink();
    throw new Error(`Session stream answered ${String(response.status)}`);
  }

  async recognizeScreenshots(images: readonly Blob[]): Promise<ScreenshotRecognitionResult> {
    if (images.length === 0) return { candidates: [], clarification: UNRECOGNIZED_CLARIFICATION };
    const screenshots = await screenshotPayloads(images);
    const parsed = await jsonRequest(this.ctx, RECOGNIZE_PATH, "POST", { screenshots }, RecognitionResultSchema);
    return { candidates: parsed.candidates, clarification: parsed.clarification };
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
    ensureOk(response, "deleteSavedRoute");
  }

  syncCheckInOutbox(batch: CheckInOutboxBatchRequest, signal?: AbortSignal): Promise<CheckInOutboxSyncResult> {
    return jsonRequest(this.ctx, OUTBOX_SYNC_PATH, "POST", batch, OutboxSyncResultSchema, {}, signal);
  }

  async readAuthStatus(): Promise<AuthStatusView> {
    return await jsonRequest(this.ctx, AUTH_STATUS_PATH, "GET", undefined, AuthStatusViewSchema);
  }

  claimGuestDraft(deviceId: string, signal?: AbortSignal): Promise<void> {
    return postNoContent(this.ctx, GUEST_CLAIM_PATH, { deviceId }, signal);
  }

  private streamFor(
    sessionId: string, response: Response, controller: AbortController, unlink: () => void,
  ): SessionStreamTransport {
    const parts = response.body === null ? emptyIterable() : this.recordDraftParts(sseParts(response.body, controller.signal));
    return {
      parts,
      send: (text) => sendSessionMessage(this.ctx, sessionId, this.messageBody(text)),
      close: () => { controller.abort(); unlink(); },
    };
  }

  private messageBody(text: string): Record<string, unknown> {
    return this.lastRequest === undefined ? { text } : { text, request: this.lastRequest };
  }

  private async* recordDraftParts(parts: AsyncIterable<SessionStreamPartV2>): AsyncGenerator<SessionStreamPartV2> {
    for await (const part of parts) {
      if (part.type === "itinerary_draft") this.draftPoints.set(part.draftId, draftPointIds(part));
      yield part;
    }
  }
}

function defaultFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return fetch(input, init);
}

const UNRECOGNIZED_CLARIFICATION = "I could not identify a Point in that screenshot. Which Bangumi or scene is it?";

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

function saveRouteRequest(
  ctx: GatewayContext, draftId: string, title: string, pointIds: readonly string[], signal?: AbortSignal,
): Promise<SavedRouteDto> {
  const body = { title, point_ids: [...pointIds] };
  const headers = { "Idempotency-Key": fnvKey(`${draftId}:${title}`) };
  return jsonRequest(ctx, SAVED_ROUTES_PATH, "POST", body, SavedRoute, headers, signal);
}

function fnvKey(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash = Math.imul(hash ^ input.charCodeAt(index), 0x01000193) >>> 0;
  }
  return `route-${hash.toString(16).padStart(8, "0")}`;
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
  for (const [name, value] of new Headers(init.headers)) headers.set(name, value);
  return ctx.fetch(resolveUrl(ctx.baseUrl, path), { ...init, headers });
}

async function jsonRequest<T>(
  ctx: GatewayContext, path: string, method: string, body: unknown, schema: z.ZodType<T>,
  extraHeaders: Readonly<Record<string, string>> = {}, signal?: AbortSignal,
): Promise<T> {
  const response = await gatewayFetch(ctx, path, withSignal(jsonInit(method, body, extraHeaders), signal));
  ensureOk(response, `${method} ${path}`);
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
  ensureOk(response, `POST ${path}`);
}

function ensureOk(response: Response, label: string): void {
  if (!response.ok) throw new Error(`${label} answered ${String(response.status)}`);
}

function linkAbort(signal: AbortSignal | undefined, controller: AbortController): () => void {
  if (signal === undefined) return () => undefined;
  const abort = (): void => { controller.abort(); };
  if (signal.aborted) { abort(); return () => undefined; }
  signal.addEventListener("abort", abort, { once: true });
  return () => { signal.removeEventListener("abort", abort); };
}

function sendSessionMessage(ctx: GatewayContext, sessionId: string, body: Record<string, unknown>): Promise<void> {
  return postNoContent(ctx, sessionPath(sessionId, "/messages"), body).catch(() => undefined);
}

function emptyIterable(): AsyncIterable<SessionStreamPartV2> {
  return {
    [Symbol.asyncIterator]: () => ({
      next: () => Promise.resolve({ done: true, value: undefined }),
    }),
  };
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
  private frames: string[] = [];
  private buffer = "";

  constructor(body: ReadableStream<Uint8Array>) {
    this.reader = body.getReader();
  }

  async next(): Promise<string | undefined> {
    const pending = this.frames.shift();
    if (pending !== undefined) return pending;
    const chunk = await nextChunk(this.reader);
    if (chunk === undefined) return undefined;
    const split = splitFrames(this.buffer + this.decoder.decode(chunk, { stream: true }));
    this.buffer = split.rest;
    this.frames.push(...split.frames);
    return this.frames.shift();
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

async function toScreenshotPayload(image: Blob): Promise<ScreenshotPayload> {
  const sample = await image.slice(0, MAX_SCREENSHOT_SAMPLE_BYTES).arrayBuffer();
  const mediaType = image.type === "" ? "application/octet-stream" : image.type;
  return { mediaType, byteLength: image.size, dataBase64: encodeBase64(new Uint8Array(sample)) };
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
