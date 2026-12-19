import { AnonLimitErrorEnvelope, UserLimitErrorEnvelope, readQuotaResetsAt, readUserQuotaResetsAt } from "@animichi/contract";
import { DefaultChatTransport } from "ai";
import type { PrepareSendMessagesRequest } from "ai";
import type { RefObject } from "react";
import { z } from "zod";
import { authHeaders } from "../../lib/auth/auth-session";
import { sessionHeaders } from "./session-headers";
import { turnKeyOf } from "./use-chat-session";
import type { ChatUIMessage } from "./use-chat-session";

/** The question this page last posted: what its request carried besides the
 * messages, and the operation that took it, once the host has named one. */
export interface PostedTurn {
  readonly body: object | undefined;
  operationId: string | undefined;
}

export interface SessionTracker {
  scope: string;
  id: string | undefined;
  /** The id a new conversation is posted under, so a question sent twice lands
   * in one conversation. It becomes `id` only when the host answers with it. */
  draftId: string | undefined;
  turn: PostedTurn | undefined;
  /** Set when the stream answering this page's own POST opened: the one
   * lane in which the fallback attribution may claim the trailing assistant
   * message for the turn when the server stamps no operation identity.
   * Cleared by the claim itself; a turn the server stamps never needs it. */
  pendingPostStream: boolean;
  /** The saved operation whose question this page has asked again. */
  replacedOperationId: string | undefined;
  operationId: string | undefined;
  /** Operations THIS page instance's own POSTs opened: the only streams whose
   * fresh offers predate every history verdict. A replayed stream — even of
   * the same operation — never enters this set. */
  ownOperations: Set<string>;
  /** Operations whose streamed response body this page read to its end — the
   * ONLY signal a reconnect's operation is truly over. The SDK keeps
   * `status === "ready"` while `reconnectToStream()` merely WAITS for the
   * response headers, so no status guess can substitute for this. */
  streamEnds: Set<string>;
  streamActivity: number;
  revision: number | undefined;
  digest: string | undefined;
  lastHttpStatus: number | undefined;
  lastErrorCode: string | undefined;
  lastQuotaResetsAt: string | undefined;
}
type SessionRef = RefObject<SessionTracker>;

function offerOf(ref: SessionRef) {
  ref.current.draftId ??= crypto.randomUUID();
  return { sessionId: ref.current.id ?? ref.current.draftId, revision: ref.current.revision, digest: ref.current.digest };
}

/** The rejection envelope's shape, as far as classification needs it. */
interface RejectionDetail {
  readonly code: string | undefined;
  readonly quotaResetsAt: string | undefined;
}

const NO_REJECTION: RejectionDetail = { code: undefined, quotaResetsAt: undefined };

const RejectionCodeEnvelope = z.object({ error: z.object({ code: z.string() }) });

/**
 * Read the rejection's error code — which separates D8 (401/403 expiry) from
 * D11 (`anon_budget_exhausted`), D12 (`anon_quota_exhausted`) and the
 * signed-in twins D19/D20 (`user_quota_exhausted` / `user_budget_exhausted`)
 * — plus the `quota_resets_at` those coded refusals carry, read through the
 * shared contract. Only failures are parsed; a streaming 2xx body is never
 * touched, let alone buffered.
 */
async function readRejection(response: Response): Promise<RejectionDetail> {
  if (response.ok) return NO_REJECTION;
  const body: unknown = await response.clone().json().catch(() => undefined);
  const anon = AnonLimitErrorEnvelope.safeParse(body);
  const user = UserLimitErrorEnvelope.safeParse(body);
  const rejection = RejectionCodeEnvelope.safeParse(body);
  const code = anon.success ? anon.data.error.code : user.success ? user.data.error.code : rejection.data?.error.code;
  return { code, quotaResetsAt: readQuotaResetsAt(body) ?? readUserQuotaResetsAt(body) };
}

function clearRejection(ref: SessionRef): void {
  ref.current.lastHttpStatus = undefined;
  ref.current.lastErrorCode = undefined;
  ref.current.lastQuotaResetsAt = undefined;
}

function recordRejection(ref: SessionRef, response: Response, rejection: RejectionDetail): void {
  ref.current.lastErrorCode = rejection.code;
  ref.current.lastQuotaResetsAt = rejection.quotaResetsAt;
  ref.current.lastHttpStatus = response.status;
}

/** Record each chat response's status and rejection detail so failures classify. */
function createTrackingFetch(ref: SessionRef, notifyStreamEnd: () => void): typeof globalThis.fetch {
  return async (input, init) => {
    const sent = { scope: ref.current.scope, turn: init?.method === "POST" ? ref.current.turn : undefined };
    clearRejection(ref);
    return trackedResponse(ref, sent, await globalThis.fetch(input, init), notifyStreamEnd);
  };
}

type SentRequest = Readonly<{ scope: string; turn: PostedTurn | undefined }>;

function trackStreamEnd(ref: SessionRef, scope: string, notifyStreamEnd: () => void): (operation: string | null) => void {
  return (operation) => {
    if (ref.current.scope !== scope || operation === null) return;
    ref.current.streamEnds.add(operation);
    ref.current.streamActivity = Date.now(); notifyStreamEnd();
  };
}

async function trackedResponse(ref: SessionRef, { scope, turn }: SentRequest, response: Response, notifyStreamEnd: () => void) {
  const rejection = await readRejection(response);
  if (ref.current.scope !== scope) return response;
  recordRejection(ref, response, rejection);
  captureNativeIdentity(ref, response, turn); markPostStream(ref, turn, response);
  const activity = () => { if (ref.current.scope === scope) ref.current.streamActivity = Date.now(); };
  return observedResponse(response, activity, () => { trackStreamEnd(ref, scope, notifyStreamEnd)(response.headers.get("x-operation-id")); });
}

/** Mark the stream answering this page's own POST: the one stream whose
 * trailing assistant message the fallback attribution may claim for the turn
 * when the server stamps no operation identity on either channel. A refusal
 * never opens this lane — only an ok response does — so another client's
 * replayed operation is never claimed. */
function markPostStream(ref: SessionRef, turn: PostedTurn | undefined, response: Response): void {
  if (turn !== undefined && turn === ref.current.turn) {
    ref.current.pendingPostStream = response.ok && turn.operationId === undefined && response.body !== null;
  }
}

type OutgoingTurn = Parameters<PrepareSendMessagesRequest<ChatUIMessage>>[0];

function headerEntries(headers: HeadersInit | undefined): Record<string, string> {
  return Object.fromEntries(new Headers(headers).entries());
}

/** Open the new turn's tracker state: the lane closes with whatever turn
 * came before — only an ok, unstamped, streaming answer to THIS turn
 * re-opens it — and the tracker points at the turn now in flight. */
function openTurn(ref: SessionRef, body: OutgoingTurn["body"]): void {
  ref.current.pendingPostStream = false;
  ref.current.turn = { body, operationId: undefined };
}

/** Rebuild the default request wire shape, adding the message-derived key. */
async function prepareTurnRequest(ref: SessionRef, turn: OutgoingTurn) {
  openTurn(ref, turn.body);
  return {
    body: { ...turn.body, id: turn.id, messages: turn.messages, trigger: turn.trigger, messageId: turn.messageId },
    headers: {
      ...headerEntries(turn.headers),
      ...await sessionHeaders({ ...offerOf(ref), turnId: turnKeyOf(turn.messages) }),
    },
  };
}

export function createSessionTransport(chatUrl: string, ref: SessionRef, notifyStreamEnd: () => void): DefaultChatTransport<ChatUIMessage> {
  return new DefaultChatTransport({
    api: chatUrl,
    fetch: createTrackingFetch(ref, notifyStreamEnd),
    prepareReconnectToStreamRequest: ({ requestMetadata }) => reconnectRequest(chatUrl, ref, requestMetadata),
    prepareSendMessagesRequest: (turn) => prepareTurnRequest(ref, turn),
  });
}


function captureNativeIdentity(ref: SessionRef, response: Response, turn: PostedTurn | undefined): void {
  if (!response.ok) return;
  const sessionId = response.headers.get("x-session-id");
  const operationId = response.headers.get("x-operation-id");
  if (sessionId) ref.current.id = sessionId;
  if (!operationId) return;
  ref.current.operationId = operationId;
  if (turn) { turn.operationId = operationId; ref.current.ownOperations.add(operationId); }
}

/** Statuses the spec forbids a response body on. Chromium sometimes hands
 * such answers a non-null but empty stream, and rewrapping one —
 * `new Response(stream, { status: 204 })` — throws `TypeError: Response with
 * null body status cannot have body`, so the wrapper is never applied to them. */
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([204, 205, 304]);

/** Observe network activity without decoding, buffering or rewriting the SDK stream.
 * `flush` is the stream's own end: the bytes are all read and the response is closed,
 * which is exactly when a watched operation's output is complete. */
export function observedResponse(response: Response, activity: () => void, ended: () => void): Response {
  activity();
  if (!response.ok || !response.body || NULL_BODY_STATUSES.has(response.status)) return response;
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) { activity(); controller.enqueue(chunk); },
    flush() { ended(); },
  }));
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

async function reconnectRequest(chatUrl: string, ref: SessionRef, metadata: unknown) {
  const sessionId = ref.current.id;
  if (!sessionId) throw new Error("A native session is required to reconnect");
  const url = new URL(chatUrl);
  url.pathname = `/v1/conversations/${encodeURIComponent(sessionId)}/stream`;
  url.search = "";
  if (ref.current.operationId && !z.object({ latest: z.literal(true) }).safeParse(metadata).success) url.searchParams.set("operation_id", ref.current.operationId);
  return { api: url.toString(), headers: await authHeaders() };
}
