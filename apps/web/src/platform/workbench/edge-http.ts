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
  ConversationHistorySnapshot,
  SavedRouteSummary,
  ScreenshotRecognitionResult,
  SessionStreamTransport,
  WorkbenchGatewayPort,
} from "../ports";
import { clearTurnstileToken } from "../../lib/turnstile/token-store";
import { candidatePickBody } from "./candidate-pick";
import { readAllHistoryPages } from "./history-reader";
import { InFlightReads } from "./in-flight-reads";
import { defaultDraftLaneStore, type DraftLaneStore } from "../../lib/draft-lanes/draft-lane-storage";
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
  /* The rotated-draft persistence seam; `null` keeps rotations in memory
   * only — the pre-reload behavior, kept for doubles that pin it. */
  readonly draftLanes?: DraftLaneStore | null;
}

interface GatewayContext {
  readonly baseUrl: string | undefined;
  readonly fetch: FetchLike;
  readonly headers: HeaderSource | undefined;
  readonly guestToken: string;
  readonly chatMode: "agent" | "v2";
  readonly chatHeaders: ChatHeaderSource | undefined;
  readonly draftLanes: DraftLaneStore | undefined;
}

interface ScreenshotPayload {
  readonly mediaType: string;
  readonly byteLength: number;
  readonly dataBase64: string;
}

function laneContextOf(options: EdgeHttpWorkbenchOptions): Pick<GatewayContext, "chatMode" | "chatHeaders" | "draftLanes"> {
  return { chatMode: options.chatMode ?? "v2", chatHeaders: options.chatHeaders, draftLanes: resolveDraftLanes(options) };
}

function contextOf(options: EdgeHttpWorkbenchOptions): GatewayContext {
  const base = { baseUrl: options.baseUrl, fetch: options.fetchImpl ?? defaultFetch, headers: options.headers, guestToken: resolveGuestToken(options) };
  return { ...base, ...laneContextOf(options) };
}

/** Create the production edge gateway adapter. */
export function createEdgeHttpWorkbenchGateway(options: EdgeHttpWorkbenchOptions = {}): WorkbenchGatewayPort {
  return new EdgeHttpWorkbenchGateway(contextOf(options));
}

/* What a clarify answer left pending on one session: the id of the pending
 * clarification the fox opened and the labels it printed per candidate id —
 * everything `candidatePickBody` needs when the visitor taps a chip. */
interface PendingClarification {
  readonly clarificationId: number | undefined;
  readonly labels: Readonly<Record<string, string>>;
}

class EdgeHttpWorkbenchGateway implements WorkbenchGatewayPort {
  private readonly ctx: GatewayContext;
  private readonly draftPoints = new Map<string, readonly string[]>();
  private readonly clarifications = new Map<string, PendingClarification>();
  /* Agent mode keys two lanes on one URL session id: the native
   * conversation (POST /v1/chat, conversation history) is keyed on the
   * canonical minted id FOREVER, while the v2 draft lane (plan/swap/stream
   * replay) can expire independently — an expired draft rotates to a fresh
   * v2 session instead of killing the conversation the visitor is still
   * having. In v2-only mode the two are one lane and this stays undefined. */
  private rotatedDraftSessions = new Map<string, string>();
  /* The reload seam coalescing: hydration and the active-run reconnect
   * both read the conversation history at mount, and an anonymous reload
   * carries a single-use Turnstile token — two simultaneous reads burn it
   * and one dies with a 403. Concurrent reads share exactly one fetch. */
  private readonly historyReads = new InFlightReads();
  private lastRequest: GuestItineraryRequest | undefined;
  private lastSessionId: string | undefined;
  private lastDraftId: string | undefined;

  constructor(ctx: GatewayContext) {
    this.ctx = ctx;
  }

  /* Which v2 session the draft lane of `sessionId` writes against: the
   * canonical one, or the rotation an expiry opened. */
  private draftSessionFor(sessionId: string): string {
    if (this.ctx.chatMode !== "agent") return sessionId;
    const rotated = this.rotatedDraftSessions.get(sessionId) ?? this.ctx.draftLanes?.read(sessionId);
    if (rotated !== undefined) this.rotatedDraftSessions.set(sessionId, rotated);
    return rotated ?? sessionId;
  }

  /* Rotation is keyed on the lane that DIED, not on whether a rotation
   * exists: two concurrent expiries of the same lane rotate it exactly
   * once (the second finds its lane already superseded and does nothing),
   * while a later expiry of the rotated lane itself rotates again — a
   * long-lived conversation must never wedge on the first replacement. */
  private rotateDraftSession(sessionId: string, expiredLane: string): void {
    if (this.ctx.chatMode !== "agent") return;
    if (this.draftSessionFor(sessionId) !== expiredLane) return;
    const rotated = crypto.randomUUID();
    this.rotatedDraftSessions.set(sessionId, rotated);
    /* Persist immediately: a reload remounts the gateway with an empty
     * memory, and the draft lives server-side on the ROTATED lane only. */
    this.ctx.draftLanes?.write(sessionId, rotated);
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
    const draft = await this.planOnLane(request, sessionId, this.draftSessionFor(sessionId), signal, false);
    this.lastSessionId = sessionId;
    return draft;
  }

  /* An in-band expiry inside the plan stream is a dead lane, not a dead
   * plan: the lane rotates once and the SAME request re-plans on the fresh
   * session — the visitor's directory handoff must never read as
   * upstream_unavailable for a lifecycle accident the lane already healed.
   * One retry only: a second expiry surfaces like any other refusal. */
  private async planOnLane(request: GuestItineraryRequest, sessionId: string, lane: string, signal: AbortSignal | undefined, retried: boolean): Promise<ItineraryDraftPart> {
    const path = sessionPath(lane, "/stream");
    const response = await gatewayFetch(this.ctx, path, withSignal(jsonInit("POST", { request }, {}), signal));
    if (!response.ok) throw await errorForResponse(response, `POST ${path}`);
    return this.readOrRetry(request, response, sessionId, lane, signal, retried);
  }

  private async readOrRetry(request: GuestItineraryRequest, response: Response, sessionId: string, lane: string, signal: AbortSignal | undefined, retried: boolean): Promise<ItineraryDraftPart> {
    try {
      return await this.readPlanDraft(response, sessionId, signal);
    } catch (error) {
      return this.retryPlanAfterExpiry(error, request, sessionId, lane, signal, retried);
    }
  }

  /* Only an agent-mode expiry heals, and exactly once: anything else is
   * the edge's typed answer and propagates unchanged, and a second expiry
   * on the retried lane surfaces like any other refusal — a lane that
   * keeps dying under the same request is broken, not merely unlucky. */
  private async retryPlanAfterExpiry(error: unknown, request: GuestItineraryRequest, sessionId: string, lane: string, signal: AbortSignal | undefined, retried: boolean): Promise<ItineraryDraftPart> {
    if (!(error instanceof EdgeHttpError) || error.code !== "session_expired" || this.ctx.chatMode !== "agent" || retried) throw error;
    this.rotateDraftSession(sessionId, lane);
    if (this.draftSessionFor(sessionId) === lane) throw error;
    return this.planOnLane(request, sessionId, this.draftSessionFor(sessionId), signal, true);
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
    /* The swap writes against the draft lane's session — the same one the
     * plan recorded into. When the lane rotated after an expiry the body
     * names the fresh session, because the canonical one holds no draft. */
    const body = this.ctx.chatMode === "agent" && request.sessionId !== this.draftSessionFor(request.sessionId)
      ? { ...request, sessionId: this.draftSessionFor(request.sessionId) }
      : request;
    return jsonRequest(this.ctx, SWAP_PATH, "POST", body, SwapStopResponseSchema);
  }

  async openSessionStream(sessionId: string, signal?: AbortSignal): Promise<SessionStreamTransport> {
    const controller = new AbortController();
    const unlink = linkAbort(signal, controller);
    /* The lane is captured ONCE at open: it is the identity of the session
     * the replay GET actually asked for, so an expiry arriving on this
     * pump names THAT lane — never whatever the rotation has moved on to. */
    const lane = this.draftSessionFor(sessionId);
    const response = await this.openReplay(sessionId, lane, controller.signal, unlink);
    this.lastSessionId = sessionId;
    const queue = this.attachReplay(response, sessionId, lane, controller);
    return this.streamFor(sessionId, controller, unlink, queue);
  }

  /* The replay pump and the mid-turn reattach both write into the one
   * queue the Session consumes; the abort listener ends it with the lane. */
  private attachReplay(response: Response, sessionId: string, lane: string, controller: AbortController): PartQueue {
    const queue = new PartQueue();
    controller.signal.addEventListener("abort", () => { queue.close(); }, { once: true });
    this.startPump(response, controller.signal, queue, sessionId, lane);
    this.reattachActiveRun(sessionId, controller.signal, queue);
    return queue;
  }

  private reattachActiveRun(sessionId: string, signal: AbortSignal, queue: PartQueue): void {
    if (this.ctx.chatMode === "agent") void this.attachActiveRun(sessionId, signal, queue);
  }

  /* A reload can land mid-turn: the model was already answering when the
   * page left, and the answer is streaming into the void. The reconnect is
   * a READ-ONLY reattach — the operation stream replays what the run has
   * committed so far and keeps streaming; no new POST fires, so the turn
   * the visitor started is exactly the turn they rejoin. */
  private async attachActiveRun(sessionId: string, signal: AbortSignal, queue: PartQueue): Promise<void> {
    const history = await this.readConversationHistory(sessionId, signal).catch(() => undefined);
    if (history?.activeRunId === undefined || signal.aborted) return;
    const path = `/v1/conversations/${encodeURIComponent(sessionId)}/stream?operation_id=${encodeURIComponent(history.activeRunId)}`;
    const response = await gatewayFetch(this.ctx, path, withSignal({ method: "GET", headers: await this.chatHeaderRecord(sessionId) }, signal)).catch(() => undefined);
    if (response === undefined || !response.ok) return;
    const body = responseBody(response);
    if (body !== null) await this.pumpAgentStream(sessionId, `reconnect-${history.activeRunId}`, body, signal, queue);
  }

  private async openReplay(sessionId: string, lane: string, signal: AbortSignal, unlink: () => void): Promise<Response> {
    const path = sessionPath(lane, "/stream");
    const response = await gatewayFetch(this.ctx, path, { method: "GET", signal });
    if (!response.ok) {
      unlink();
      throw await errorForResponse(response, `GET ${path}`);
    }
    return response;
  }

  private startPump(response: Response, signal: AbortSignal, queue: PartQueue, sessionId?: string, lane?: string): void {
    const body = responseBody(response);
    if (body !== null) void this.pumpInto(body, signal, queue, sessionId, lane);
  }

  private streamFor(
    sessionId: string, controller: AbortController, unlink: () => void, queue: PartQueue,
  ): SessionStreamTransport {
    return {
      parts: queue,
      send: (text) => this.sendMessage(sessionId, text, controller.signal, queue),
      ...this.clarifyVerbs(sessionId, controller.signal, queue),
      close: () => { queue.close(); controller.abort(); unlink(); },
    };
  }

  /* Only the agent lane carries a selection channel; v2 transports omit
   * the verb entirely so callers can tell the two apart. */
  private clarifyVerbs(sessionId: string, signal: AbortSignal, queue: PartQueue): { readonly sendClarificationChoice?: (choiceId: string, clarificationId?: number) => Promise<void> } {
    if (this.ctx.chatMode !== "agent") return {};
    return { sendClarificationChoice: (choiceId: string, clarificationId?: number) => this.sendClarificationChoice(sessionId, choiceId, signal, queue, clarificationId) };
  }

  /* The headers one native-tier call rides: the same Bearer/BYOK/Turnstile/
   * locale/offer ladder `POST /v1/chat` carries — the conversation routes
   * authenticate on exactly the same identity chain. */
  private async chatHeaderRecord(sessionId: string, turnId?: string): Promise<Record<string, string>> {
    if (this.ctx.chatHeaders === undefined) return {};
    return { ...await this.ctx.chatHeaders({ sessionId, turnId: turnId ?? nextTurnId() }) };
  }

  /* The native conversation's persisted transcript, reduced to bubbles.
   * A 404 is not an error: a session the visitor minted but never turned
   * has no history rows yet, and hydrating it is an empty transcript.
   * Concurrent readers share ONE fetch: the anonymous reload's single-use
   * Turnstile token must not burn twice before the verifier caches. */
  async readConversationHistory(sessionId: string, signal?: AbortSignal): Promise<ConversationHistorySnapshot> {
    const snapshot = await this.historyReads.read(sessionId, (shared) => this.readHistoryPages(sessionId, shared), signal);
    this.seedPendingClarification(sessionId, snapshot);
    return snapshot;
  }

  private async readHistoryPages(sessionId: string, signal: AbortSignal): Promise<ConversationHistorySnapshot> {
    const headers = await this.chatHeaderRecord(sessionId);
    return readAllHistoryPages((offset, pageSignal) => this.fetchHistoryPage(sessionId, headers, offset, pageSignal ?? signal), signal);
  }

  /* One page read: the offset rides the query, the auth headers were
   * minted once for the whole logical read — Turnstile verifies once and
   * every later page of the same read hits the verifier's own cache. */
  private async fetchHistoryPage(sessionId: string, headers: Readonly<Record<string, string>>, offset: number, signal: AbortSignal): Promise<unknown> {
    const path = `/v1/conversations/${encodeURIComponent(sessionId)}/messages?offset=${String(offset)}`;
    const response = await gatewayFetch(this.ctx, path, withSignal({ method: "GET", headers: { ...headers } }, signal));
    if (response.status === 404) return emptyHistoryPage();
    if (!response.ok) throw await errorForResponse(response, `GET ${path}`);
    return response.json();
  }

  /* The reload re-arms the selection channel: a pending clarification the
   * server still holds open must answer a chip click exactly as if the
   * page never left, because for the fox it never did. */
  private seedPendingClarification(sessionId: string, snapshot: ConversationHistorySnapshot): void {
    const pending = snapshot.pendingClarification;
    if (pending === undefined || this.clarifications.has(sessionId)) return;
    const labels = Object.fromEntries(pending.choices.map((choice) => [choice.id, choice.label]));
    this.clarifications.set(sessionId, { clarificationId: pending.clarificationId, labels });
  }

  /* The deterministic selection channel: the chip click rides POST /v1/chat
   * as a structured pick — empty message parts plus the candidate id and
   * the pending clarification's revision — and the fox's reply streams into
   * the SAME queue the turn lane feeds, so a selection is indistinguishable
   * from any other answered turn downstream. */
  private pickBody(sessionId: string, choiceId: string, turnId: string): Record<string, unknown> {
    const pending = this.clarifications.get(sessionId);
    const label = pending?.labels[choiceId] ?? choiceId;
    const pick = candidatePickBody({ candidateId: choiceId, label, clarificationId: pending?.clarificationId });
    return { id: sessionId, messages: [{ id: `pick-${turnId}`, role: "user", parts: [] }], trigger: "submit-message", ...pick };
  }

  private async sendClarificationChoice(sessionId: string, choiceId: string, signal: AbortSignal, queue: PartQueue, clarificationId?: number): Promise<void> {
    if (!this.clarificationMatches(sessionId, clarificationId)) return;
    const sent = await this.postClarificationPick(sessionId, choiceId, signal, queue);
    if (sent) this.settlePendingClarification(sessionId, clarificationId);
  }

  /* A stale chip answers nothing: the submitted revision must match the
   * pending one exactly — silently substituting the newer revision would
   * answer a question the visitor never read. An untagged click (no
   * revision on the wire, no revision pending) is the legacy shape and
   * passes through. */
  private clarificationMatches(sessionId: string, clarificationId: number | undefined): boolean {
    if (clarificationId === undefined) return true;
    return this.clarifications.get(sessionId)?.clarificationId === clarificationId;
  }

  private async postClarificationPick(sessionId: string, choiceId: string, signal: AbortSignal, queue: PartQueue): Promise<boolean> {
    const turnId = nextTurnId();
    const extra = await this.chatHeaderRecord(sessionId, turnId);
    const response = await gatewayFetch(this.ctx, "/v1/chat", withSignal(jsonInit("POST", this.pickBody(sessionId, choiceId, turnId), extra), signal)).catch(() => undefined);
    if (response === undefined) return false;
    if (!response.ok) { await this.failAgentTurn(response, queue); return false; }
    const stream = responseBody(response);
    if (stream === null) return true;
    return this.pumpAgentStream(sessionId, turnId, stream, signal, queue);
  }

  /* A completed pick closes the question it answered — unless the stream
   * already opened a NEWER one, which is the pending clarification now. */
  private settlePendingClarification(sessionId: string, clarificationId: number | undefined): void {
    const pending = this.clarifications.get(sessionId);
    if (pending === undefined || pending.clarificationId !== clarificationId) return;
    this.clarifications.delete(sessionId);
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
      ...(this.lastSessionId === undefined ? {} : { sessionId: this.draftSessionFor(this.lastSessionId) }),
      ...(this.lastDraftId === undefined ? {} : { guestDraftId: this.lastDraftId }),
    };
  }

  private messageBody(text: string): Record<string, unknown> {
    return this.lastRequest === undefined ? { text } : { text, request: this.lastRequest };
  }

  private async pumpInto(body: ReadableStream<Uint8Array>, signal: AbortSignal, queue: PartQueue, sessionId?: string, lane?: string): Promise<void> {
    try {
      await this.pushAll(body, signal, queue, sessionId, lane);
    } catch {
      // Replay ended abnormally; the live queue stays open until close/expiry.
    }
  }

  private async sendMessage(sessionId: string, text: string, signal: AbortSignal, queue: PartQueue): Promise<void> {
    if (this.ctx.chatMode === "agent") return this.sendAgentMessage(sessionId, text, signal, queue);
    const response = await this.postMessage(sessionId, text, signal);
    const body = responseBody(response);
    /* v2 mode never rotates — the lane of a v2 send is the session itself. */
    if (body !== null) await this.pushAll(body, signal, queue, sessionId, sessionId);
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

  /* Pumps one agent stream into the queue; resolves `false` when the
   * stream carried a failure event — the clarify lane reads that as "the
   * selection did NOT succeed" and keeps the pending question open. */
  private async pumpAgentStream(sessionId: string, turnId: string, body: ReadableStream<Uint8Array>, signal: AbortSignal, queue: PartQueue): Promise<boolean> {
    const state = agentStreamState();
    let clean = true;
    for await (const frame of sseFrames(body, signal)) {
      if (signal.aborted) return clean;
      clean = await this.applyAgentFrame(sessionId, turnId, signal, state, frame, queue) && clean;
    }
    return clean;
  }

  private async applyAgentFrame(sessionId: string, turnId: string, signal: AbortSignal, state: ReturnType<typeof agentStreamState>, frame: string, queue: PartQueue): Promise<boolean> {
    const payload = framePayload(frame);
    if (payload === undefined) return true;
    let clean = true;
    for (const event of translateChunk(state, payload)) {
      await this.applyAgentEvent(sessionId, turnId, signal, event, queue);
      if (event.type === "failure") clean = false;
    }
    return clean;
  }

  /* The wire's answer id is the fixed literal "response" — within one turn
   * that merges streaming updates into one bubble, but across turns it
   * would REPLACE the previous answer instead of appending the new one.
   * Prefixing with this send's turn id namespaces the bubble per turn:
   * in-turn updates merge, cross-turn answers append. */
  private async applyAgentEvent(sessionId: string, turnId: string, signal: AbortSignal, event: ReturnType<typeof translateChunk>[number], queue: PartQueue): Promise<void> {
    if (event.type === "assistant") queue.push({ type: "assistant_message", messageId: `${turnId}/${event.messageId}`, text: event.text });
    else if (event.type === "stage") queue.push({ type: "fox_stage", stage: event.stage });
    else if (event.type === "clarify") this.applyClarifyEvent(sessionId, event, queue);
    else if (event.type === "itinerary") await this.planInto(sessionId, event.pointIds, signal, queue);
    else if (event.type === "results") this.applyResultsEvent(event, queue);
    else queue.push(agentFailurePart(event.message));
  }

  /* The pilgrimage spots a place-selection answer found: they render as
   * selectable Points — tapping one plans it into the session-scoped draft
   * through the host's own candidate lane. */
  private applyResultsEvent(event: Extract<ReturnType<typeof translateChunk>[number], { type: "results" }>, queue: PartQueue): void {
    queue.push({ type: "micro_block", block: { kind: "SearchResultPoints", points: [...event.points] } });
  }

  /* The chips render exactly as before, and the pending clarification is
   * remembered per session: a later chip click must name the revision the
   * fox opened, or the deterministic selection channel cannot match it. */
  private applyClarifyEvent(sessionId: string, event: Extract<ReturnType<typeof translateChunk>[number], { type: "clarify" }>, queue: PartQueue): void {
    const labels = Object.fromEntries(event.choices.map((choice) => [choice.id, choice.label]));
    this.clarifications.set(sessionId, { clarificationId: event.clarificationId, labels });
    const chips = { kind: "ClarifyChoiceChips" as const, question: event.question, choices: [...event.choices] };
    const block = event.clarificationId === undefined ? chips : { ...chips, clarificationId: event.clarificationId };
    queue.push({ type: "micro_block", block });
  }

  /* The agent names the Points, the session-scoped door plans them: the draft
   * AND its recording land atomically, so Swap and Save light up on the same
   * session the fox just planned. The turn's own abort signal governs both
   * the POST and the response pump: closing the transport mid-plan stops the
   * read instead of leaking a detached pump into a closed queue. */
  private async planInto(sessionId: string, pointIds: readonly string[], signal: AbortSignal, queue: PartQueue): Promise<void> {
    const lane = this.draftSessionFor(sessionId);
    const expired = await this.planOnLaneInto(sessionId, lane, pointIds, signal, queue);
    /* The retry carries the freshly rotated lane exactly once: the draft
     * the fox already chose still lands — an expiry is a lifecycle
     * accident, never a reason the visitor's plan silently vanishes. */
    if (!expired || this.ctx.chatMode !== "agent" || this.draftSessionFor(sessionId) === lane) return;
    const retried = await this.planOnLaneInto(sessionId, this.draftSessionFor(sessionId), pointIds, signal, queue);
    if (retried) queue.push({ type: "session_error", code: "planning_failed", message: "Draft session expired during planning", retryable: true });
  }

  /* One plan POST pumped into the queue. Returns whether the stream
   * carried a session expiry — the caller rotates and retries, while the
   * parts themselves still flow through acceptPart so nothing else about
   * the lane's grammar changes. */
  private async planOnLaneInto(sessionId: string, lane: string, pointIds: readonly string[], signal: AbortSignal, queue: PartQueue): Promise<boolean> {
    const response = await gatewayFetch(this.ctx, sessionPath(lane, "/stream"), withSignal(jsonInit("POST", { request: { pointIds: [...pointIds] } }, {}), signal));
    if (!response.ok) { queue.push(agentFailurePart(`planning answered ${String(response.status)}`)); return false; }
    const body = responseBody(response);
    if (body === null) return false;
    return this.pushPlanParts(body, signal, queue, sessionId, lane);
  }

  private async pushPlanParts(body: ReadableStream<Uint8Array>, signal: AbortSignal, queue: PartQueue, sessionId: string, lane: string): Promise<boolean> {
    let expired = false;
    for await (const part of sseParts(body, signal)) {
      if (signal.aborted) return expired;
      if (part.type === "session_error" && part.code === "session_expired") expired = this.expiredDuring(sessionId, lane);
      else this.acceptPart(part, queue, sessionId);
    }
    return expired;
  }

  /* The expiry marker inside a plan stream: rotate for the retry, and the
   * terminal part itself never reaches the conversation — the retried
   * plan's draft is the only answer the visitor should see. There is no
   * v2 path here: plan streams only ever run on the agent lane, where the
   * turn-lane `send` dispatch guarantees the mode. */
  private expiredDuring(sessionId: string, lane: string): boolean {
    this.rotateDraftSession(sessionId, lane);
    return true;
  }

  private async postMessage(sessionId: string, text: string, signal: AbortSignal): Promise<Response> {
    const path = sessionPath(sessionId, "/messages");
    const response = await gatewayFetch(this.ctx, path, withSignal(jsonInit("POST", this.messageBody(text), {}), signal));
    if (!response.ok) throw await errorForResponse(response, `POST ${path}`);
    return response;
  }

  private async pushAll(body: ReadableStream<Uint8Array>, signal: AbortSignal, queue: PartQueue, sessionId?: string, lane?: string): Promise<void> {
    for await (const part of sseParts(body, signal)) {
      if (signal.aborted) return;
      this.acceptPart(part, queue, sessionId, lane);
    }
  }

  private recordDraft(part: ItineraryDraftPart): void {
    this.draftPoints.set(part.draftId, draftPointIds(part));
    this.lastDraftId = part.draftId;
  }

  private acceptPart(part: SessionStreamPartV2, queue: PartQueue, sessionId?: string, lane?: string): void {
    if (part.type === "itinerary_draft") this.recordDraft(part);
    if (part.type === "session_error" && part.code === "session_expired") {
      this.expireLane(queue, sessionId, lane);
      return;
    }
    queue.push(part);
  }

  /* An expired v2 draft lane means different things per mode. In v2-only
   * mode the draft IS the conversation, so expiry is terminal: the part
   * reaches the Session, the queue closes, the composer dies with it. In
   * agent mode the conversation lives on the native tier and the draft is
   * a satellite: the lane rotates to a fresh v2 session for the next
   * plan/swap, and NEITHER the part NOR the close reaches the shared
   * transport — killing it would abort the signal every /v1/chat send
   * rides, turning a dead draft into a dead conversation. */
  private expireLane(queue: PartQueue, sessionId: string | undefined, lane: string | undefined): void {
    if (this.ctx.chatMode === "agent") {
      /* The lane the expiry names is the one the pump was opened against —
       * captured at open time, never re-read here: a rotation that already
       * happened makes a stale pump's expiry a no-op by construction. */
      if (sessionId !== undefined && lane !== undefined) this.rotateDraftSession(sessionId, lane);
      return;
    }
    queue.push({ type: "session_error", code: "session_expired", message: "the draft session expired", retryable: false });
    queue.close();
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

/* The 404 stand-in: a conversation that does not exist yet pages as an
 * empty first page with no cursor — the accumulation loop then reads zero
 * rows and finishes immediately. */
function emptyHistoryPage(): Record<string, unknown> {
  return { messages: [], revision: 0, next_offset: null };
}

function resolveDraftLanes(options: EdgeHttpWorkbenchOptions): DraftLaneStore | undefined {
  if (options.draftLanes === null) return undefined;
  return options.draftLanes ?? defaultDraftLaneStore();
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
