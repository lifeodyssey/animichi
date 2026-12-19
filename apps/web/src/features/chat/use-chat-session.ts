import { Chat, useChat } from "@ai-sdk/react";
import type { UseChatHelpers } from "@ai-sdk/react";
import { ChatResponseDataPart } from "@animichi/contract";
import type { ChatDataPart } from "@animichi/contract";
import { generateId } from "ai";
import type { UIMessage } from "ai";
import { useCallback, useEffect, useReducer, useRef } from "react";
import type { RefObject } from "react";
import type { PostedTurn } from "./native-chat-transport";
import { assignedSessionIdIn } from "./data-parts";
import { useResendCandidatePick, useSendCandidatePick } from "./selection/candidate-pick-transport";
import type { SelectedPointsBody } from "./selection/use-recompute-turn";
import { createSessionTransport } from "./native-chat-transport";
import type { SessionTracker } from "./native-chat-transport";
import type { SessionOffer } from "./session-headers";
import { useTurnReading } from "./use-turn-reading";
import { useTurnResend } from "./use-turn-resend";

/**
 * Typed UI message: the `data-response` part carries the contract envelope,
 * so streamed frames are schema-validated by the AI SDK before they can
 * overwrite an existing same-ID part (`dataPartSchemas`).
 */
export type ChatUIMessage = UIMessage<unknown, { response: ChatDataPart }>;

// AI SDK 7.x (verified at 7.0.47) looks the schema up by the stripped name
// ("response") when validating whole messages but by the full chunk type ("data-response")
// while streaming, so the schema is registered under both keys.
const dataPartSchemas = {
  response: ChatResponseDataPart,
  "data-response": ChatResponseDataPart,
};

type SessionRef = RefObject<SessionTracker>;

function emptyTracker(scope: string, sessionId: string | undefined): SessionTracker {
  return { scope, id: sessionId, draftId: undefined, turn: undefined, pendingPostStream: false, replacedOperationId: undefined, operationId: undefined, ownOperations: new Set(), streamEnds: new Set(), streamActivity: 0, ...blankOffer(), ...blankRejection() };
}

function blankOffer(): { revision: undefined; digest: undefined } {
  return { revision: undefined, digest: undefined };
}

function blankRejection(): { lastHttpStatus: undefined; lastErrorCode: undefined; lastQuotaResetsAt: undefined } {
  return { lastHttpStatus: undefined, lastErrorCode: undefined, lastQuotaResetsAt: undefined };
}

function scopeOf(sessionId?: string): string {
  return `chat:${sessionId ?? "draft"}`;
}

/** Track the server-assigned session id, reset whenever the URL identity changes. */
function useSessionTracker(sessionId: string | undefined, scope: string): SessionRef {
  const ref = useRef<SessionTracker>(emptyTracker(scope, sessionId));
  if (ref.current.scope !== scope) {
    ref.current = emptyTracker(scope, sessionId);
  }
  return ref;
}

function captureSessionOffer(ref: SessionRef, part: Readonly<{ data: ChatDataPart }>): void {
  const { revision, session_digest } = part.data;
  const assigned = assignedSessionIdIn(part.data);
  if (assigned !== undefined) ref.current.id = assigned;
  if (typeof revision === "number") ref.current.revision = revision;
  if (typeof session_digest === "string" && session_digest !== "") ref.current.digest = session_digest;
}

/** The Session offer to echo on the next turn (TURN-4 #955). */
function offerOf(ref: SessionRef): SessionOffer {
  return { sessionId: ref.current.id, revision: ref.current.revision, digest: ref.current.digest };
}

/**
 * The turn idempotency key, derived from the outgoing message itself
 * (W1 #1220, replacing the connection-lifecycle `pendingTurnId`): the same
 * message resent — a regenerate after a drop — carries the SAME `x-turn-id`
 * so the server dedups it, while any NEW message (a clarify pick fired while
 * the previous stream never finished included) gets its own fresh key.
 */
export function turnKeyOf(messages: readonly ChatUIMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "user") return `turn-${message.id}`;
  }
  return `turn-${generateId()}`;
}

/** Handlers pinned to their scope epoch so a late frame from a previous
 * scope's stream cannot fire the current callback. */
function chatHandlers(scope: string, ref: SessionRef) {
  return {
    onData: (part: { data: ChatDataPart }) => {
      if (ref.current.scope === scope) captureSessionOffer(ref, part);
    },
  };
}

function createScopedChat(chatUrl: string, scope: string, ref: SessionRef, notifyStreamEnd: () => void): Chat<ChatUIMessage> {
  return new Chat<ChatUIMessage>({
    id: scope,
    transport: createSessionTransport(chatUrl, ref, notifyStreamEnd),
    dataPartSchemas,
    ...chatHandlers(scope, ref),
  });
}


interface ScopedChat {
  scope: string;
  chat: Chat<ChatUIMessage>;
}

/** Stop the outgoing scope's stream before the next scope's chat takes over. */
function switchScopedChat(
  previous: ScopedChat | null,
  chatUrl: string,
  scope: string,
  ref: SessionRef,
  notifyStreamEnd: () => void,
): ScopedChat {
  void previous?.chat.stop();
  return { scope, chat: createScopedChat(chatUrl, scope, ref, notifyStreamEnd) };
}

function useScopedChat(chatUrl: string, scope: string, ref: SessionRef, notifyStreamEnd: () => void): Chat<ChatUIMessage> {
  const holder = useRef<ScopedChat | null>(null);
  if (holder.current === null || holder.current.scope !== scope) {
    holder.current = switchScopedChat(holder.current, chatUrl, scope, ref, notifyStreamEnd);
  }
  return holder.current.chat;
}

/**
 * `useChat` over `/v1/chat` (AI SDK UI message stream, spec S1.1 SD-9).
 *
 * The chat instance is scoped to the `?session=` identity: switching sessions
 * stops the previous stream, recreates the Chat, and the construction-time
 * epoch guard drops any frame that still arrives late — an in-flight stream
 * from the previous session can never mix into the next one. The
 * backend-assigned `session_id` from `data-response` frames is fed back into
 * follow-up requests through the transport's `prepareSendMessagesRequest`,
 * which also derives the per-message `x-turn-id` (W1 #1220).
 */
function useOperationReaders(ref: SessionRef) {
  return {
    operationIdOf: useCallback(() => ref.current.operationId, [ref]),
    isOwnOperation: useCallback((operationId: string) => ref.current.ownOperations.has(operationId), [ref]),
    streamEnded: useCallback((operationId: string) => ref.current.streamEnds.has(operationId), [ref]),
  };
}

function useRejectionReaders(ref: SessionRef) {
  return {
    lastHttpStatus: useCallback(() => ref.current.lastHttpStatus, [ref]),
    lastErrorCode: useCallback(() => ref.current.lastErrorCode, [ref]),
    lastQuotaResetsAt: useCallback(() => ref.current.lastQuotaResetsAt, [ref]),
  };
}

function useTrackerReaders(ref: SessionRef, streamEndCount: number) {
  const sessionIdOf = useCallback(() => ref.current.id, [ref]);
  const sessionOfferOf = useCallback(() => offerOf(ref), [ref]);
  const streamActivityOf = useCallback(() => ref.current.streamActivity, [ref]);
  return { streamEndCount, streamActivityOf, sessionIdOf, sessionOfferOf, ...useOperationReaders(ref), ...useRejectionReaders(ref) };
}

/** What the retry reads of the turns this page has posted and replaced. */
function useTurnReaders(ref: SessionRef) {
  const postedTurn = useCallback(() => ref.current.turn, [ref]);
  const replacedOperationIdOf = useCallback(() => ref.current.replacedOperationId, [ref]);
  return { postedTurn, replacedOperationIdOf };
}

/** A part-less turn boundary. Without the marker, AI SDK 7.x (verified at 7.0.47) continues the
 * previous assistant message (`createStreamingUIMessageState` reuses an assistant
 * `lastMessage`) and the same-ID `response` part would overwrite the prior
 * card instead of appending the E1 living-document version. It carries no
 * user utterance — the server must not persist a user row for it (the
 * skip-empty-utterance guard in `persistence.py`, #273 Task 3). */
function recomputeMarker(): ChatUIMessage {
  return { id: `recompute-${generateId()}`, role: "user", parts: [] };
}

type SendHelpers = Pick<UseChatHelpers<ChatUIMessage>, "sendMessage" | "setMessages">;

/**
 * E2 bypass send (issue #273 S1.7): re-submit the conversation with only a
 * `selected_point_ids` body — no new user utterance. AI SDK 7.x (verified at 7.0.47)'s
 * `DefaultChatTransport` merges the per-call body (`{...resolvedBody,
 * ...options.body}`), so the field reaches `_optional_ids` unchanged.
 */
function useSendSelectedPoints({ sendMessage, setMessages }: SendHelpers) {
  return useCallback(
    (body: SelectedPointsBody) => {
      setMessages((current) => [...current, recomputeMarker()]);
      void sendMessage(undefined, { body: { ...body } });
    },
    [sendMessage, setMessages],
  );
}

export function useChatSession(chatUrl: string, sessionId?: string, resume = false) {
  const [streamEndCount, notifyStreamEnd] = useReducer((value: number) => value + 1, 0);
  const scope = scopeOf(sessionId);
  const ref = useSessionTracker(sessionId, scope);
  const chat = useScopedChat(chatUrl, scope, ref, notifyStreamEnd);
  useEffect(() => () => { void chat.stop(); }, [chat]);
  return useChatSessionHelpers(chat, ref, resume, streamEndCount);
}

function useChatSessionHelpers(chat: Chat<ChatUIMessage>, ref: SessionRef, resume: boolean, streamEndCount: number) {
  const helpers = useChat<ChatUIMessage>({ chat, resume });
  useFallbackAttribution(helpers, ref);
  const selection = useSelectionSends(helpers), retry = { ...useTurnReading(helpers), ...useTurnResend(helpers, ref) };
  return { ...helpers, ...selection, ...retry, ...useTrackerReaders(ref, streamEndCount), ...useTurnReaders(ref) };
}

/** Attribute the turn's assistant message when the server stamped nothing.
 *
 * The edge stamps every operation twice — the `x-operation-id` response
 * header and the stream's `start.messageId` — so a stream answering this
 * page's own POST normally enters `ownOperations` before its first frame.
 * Neither stamp exists on a stream that is not the edge's live answer, yet
 * attribution is sound for exactly one case: the stream answering this
 * page's own POST (`pendingPostStream`), whose only assistant message is
 * that POST's answer. A reconnect never opens that lane — the transport
 * marks it only for an ok POST response — so a refusal followed by another
 * client's replayed operation is never claimed. The claim clears the lane:
 * the next turn re-marks it only when its own POST opens. */
function claimableAssistant(messages: readonly ChatUIMessage[], turn: PostedTurn | undefined, status: string): string | undefined {
  if (turn === undefined || turn.operationId !== undefined || status === "error") return undefined;
  const last = messages.at(-1);
  return last?.role === "assistant" ? last.id : undefined;
}

function useFallbackAttribution(helpers: UseChatHelpers<ChatUIMessage>, ref: SessionRef): void {
  const { messages, status } = helpers;
  useClaimTrailingAssistant(messages, status, ref);
  useLaneExpiry(status, ref);
}

/** The claim, first: while the lane is open and the unstamped stream's
 * trailing assistant message is the only thing it could have answered, the
 * turn takes that message as its operation and the lane closes with it. */
function useClaimTrailingAssistant(messages: readonly ChatUIMessage[], status: string, ref: SessionRef): void {
  useEffect(() => {
    if (!ref.current.pendingPostStream) return;
    const claim = claimableAssistant(messages, ref.current.turn, status);
    if (claim === undefined) return;
    if (ref.current.turn !== undefined) ref.current.turn.operationId = claim;
    ref.current.ownOperations.add(claim); ref.current.pendingPostStream = false;
  }, [messages, status, ref]);
}

/** The lane never survives the turn that opened it: when the unstamped
 * stream settles WITHOUT yielding an assistant message — an abnormal end,
 * an empty stream, a rejection consumed as one — nothing more can ever
 * arrive for this turn, and a lane left open would let the NEXT stream
 * (a replay of another client's operation included) be claimed as this
 * page's own. Runs after the claim effect, so a claim in the same pass
 * closes the lane before the expiry reads it. */
function useLaneExpiry(status: string, ref: SessionRef): void {
  useEffect(() => {
    if (!ref.current.pendingPostStream) return;
    if (status === "ready" || status === "error") ref.current.pendingPostStream = false;
  }, [status, ref]);
}

/** The structured sends, whose requests carry a selection instead of an utterance. */
function useSelectionSends(helpers: UseChatHelpers<ChatUIMessage>) {
  return {
    sendSelectedPoints: useSendSelectedPoints(helpers),
    sendCandidatePick: useSendCandidatePick(helpers),
    resendCandidatePick: useResendCandidatePick(helpers),
  };
}

export type ChatSession = ReturnType<typeof useChatSession>;
