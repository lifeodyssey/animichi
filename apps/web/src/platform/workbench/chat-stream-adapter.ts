/**
 * The pure half of the workbench's agent-chat transport: building the exact
 * `POST /v1/chat` envelope the native agent tier admits, and translating its
 * Vercel AI SDK UIMessage stream into the v2 Session stream parts the
 * itinerary Session already consumes. Zero JSX, zero network: everything
 * here is a pure function over strings and chunk records, so the translation
 * is provable in a unit test without a single fetch.
 */

import { ChatResponseDataPart } from "@animichi/contract";
import { searchResultPointsOf } from "./search-result-points";
import type { SessionStreamPartV2 } from "@animichi/contract";

/** The `POST /v1/chat` envelope the native agent tier's chat-envelope reader accepts. */
export function agentChatBody(sessionId: string, messageId: string, text: string): Record<string, unknown> {
  return {
    id: sessionId,
    messages: [{ id: messageId, role: "user", parts: [{ type: "text", text }] }],
    trigger: "submit-message",
  };
}

/** One fresh per-send turn id: the intake's dedupe key, so a retried POST resolves to the turn already committed. */
export function nextTurnId(): string {
  return `turn-${crypto.randomUUID()}`;
}

export type AgentStreamEvent =
  | { readonly type: "assistant"; readonly messageId: string; readonly text: string }
  | { readonly type: "stage"; readonly stage: "planning" | "curating" }
  | { readonly type: "clarify"; readonly question: string; readonly clarificationId: number | undefined; readonly choices: readonly { readonly id: string; readonly label: string }[] }
  | { readonly type: "itinerary"; readonly pointIds: readonly string[] }
  | { readonly type: "results"; readonly points: readonly { readonly id: string; readonly name: string }[] }
  | { readonly type: "failure"; readonly message: string };

interface AgentStreamState {
  readonly events: AgentStreamEvent[];
  readonly text: Map<string, string>;
  /* The validated `data-response` envelope's own verdict — the ONLY
   * confirmation a clarification pick may settle on: a clean HTTP 200
   * stream carrying `success: false` is the server REFUSING the pick in
   * prose, not an error, and never an answer. */
  verdict: boolean | undefined;
}

const PLANNING_TOOLS: Readonly<Record<string, true>> = { plan_route: true };
const CURATING_TOOLS: Readonly<Record<string, true>> = { resolve_anime: true, search_bangumi: true, search_nearby: true };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/* Chunks whose `data:` payload is not an object — the `[DONE]` sentinel
 * above all — carry nothing the Session needs. */
export function parseUiMessageChunk(payload: string): Record<string, unknown> | undefined {
  if (payload.trim() === "[DONE]") return undefined;
  try {
    const parsed: unknown = JSON.parse(payload);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function applyTextDelta(state: AgentStreamState, chunk: Record<string, unknown>): void {
  if (typeof chunk.id !== "string" || typeof chunk.delta !== "string") return;
  const text = (state.text.get(chunk.id) ?? "") + chunk.delta;
  state.text.set(chunk.id, text);
  if (text !== "") state.events.push({ type: "assistant", messageId: chunk.id, text });
}

function applyToolStart(state: AgentStreamState, chunk: Record<string, unknown>): void {
  if (typeof chunk.toolName !== "string") return;
  if (PLANNING_TOOLS[chunk.toolName] === true) state.events.push({ type: "stage", stage: "planning" });
  else if (CURATING_TOOLS[chunk.toolName] === true) state.events.push({ type: "stage", stage: "curating" });
}

function clarifyChoiceOf(candidate: unknown): { id: string; label: string } | undefined {
  if (!isRecord(candidate)) return undefined;
  const id = candidate.id ?? candidate.bangumi_id;
  const label = candidate.title ?? candidate.name;
  if ((typeof id !== "string" && typeof id !== "number") || typeof label !== "string" || label === "") return undefined;
  return { id: String(id), label };
}

function clarifyChoicesOf(candidates: readonly unknown[]): { id: string; label: string }[] {
  return candidates.slice(0, 6).flatMap((candidate) => {
    const choice = clarifyChoiceOf(candidate);
    return choice === undefined ? [] : [choice];
  });
}

function itineraryIdsOf(data: Record<string, unknown>): string[] {
  const ids: string[] = [];
  const itinerary = isRecord(data.itinerary) ? data.itinerary : undefined;
  for (const point of Array.isArray(itinerary?.ordered_points) ? itinerary.ordered_points : []) {
    const id = typeof point === "string" ? point : isRecord(point) && typeof point.id === "string" ? point.id : "";
    if (id !== "" && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function pushAnswerMessage(state: AgentStreamState, message: string | undefined): void {
  if (typeof message === "string" && message !== "") state.events.push({ type: "assistant", messageId: "response", text: message });
}

function applyResponseData(state: AgentStreamState, data: unknown): void {
  const parsed = ChatResponseDataPart.safeParse(data);
  if (!parsed.success) return;
  const answer = parsed.data;
  if (typeof answer.success === "boolean") state.verdict = answer.success;
  pushAnswerMessage(state, answer.message);
  if (answer.intent === "clarify") applyClarify(state, answer);
  if (answer.data !== undefined) applyAnswerData(state, answer.intent, answer.data);
}

function applyAnswerData(state: AgentStreamState, intent: string, data: Record<string, unknown>): void {
  applyItineraryIds(state, intent, data);
  applySearchResults(state, intent, data);
}

/* A place-selection answer carries its found spots in `results.rows`, not
 * an itinerary: the shared projector validates row by row, so the stream
 * and the reload hydration render bit-for-bit the same selectable Points. */
function applySearchResults(state: AgentStreamState, intent: string, data: Record<string, unknown>): void {
  const points = searchResultPointsOf(intent, data);
  if (points.length > 0) state.events.push({ type: "results", points });
}

function applyClarify(state: AgentStreamState, answer: { readonly message?: string | undefined; readonly data?: { readonly reason?: string | undefined; readonly clarification_id?: number | undefined; readonly candidates?: readonly unknown[] | undefined } | undefined }): void {
  const choices = clarifyChoicesOf(answer.data?.candidates ?? []);
  const question = answer.message ?? answer.data?.reason ?? "";
  /* The clarification id rides the event so the pick can name the exact
   * pending clarification it answers — without it the deterministic
   * selection channel cannot match the click to the open question. */
  if (choices.length >= 2 && question !== "") state.events.push({ type: "clarify", question, clarificationId: answer.data?.clarification_id, choices });
}

function applyItineraryIds(state: AgentStreamState, intent: string, data: Record<string, unknown>): void {
  if (!["plan_route", "plan_selected", "plan_multi", "partial"].includes(intent)) return;
  const ids = itineraryIdsOf(data);
  if (ids.length > 0) state.events.push({ type: "itinerary", pointIds: ids });
}

function applyDataChunk(state: AgentStreamState, chunk: Record<string, unknown>): void {
  if (chunk.type === "data-response") applyResponseData(state, chunk.data);
}

/** Fold one parsed UIMessage chunk into the accumulated translation state. */
export function foldUiMessageChunk(state: AgentStreamState, chunk: Record<string, unknown>): void {
  if (chunk.type === "text-delta") applyTextDelta(state, chunk);
  else if (chunk.type === "tool-input-start") applyToolStart(state, chunk);
  else if (typeof chunk.type === "string" && chunk.type.startsWith("data-")) applyDataChunk(state, chunk);
  else if (chunk.type === "error") {
    state.events.push({ type: "failure", message: typeof chunk.errorText === "string" && chunk.errorText !== "" ? chunk.errorText : "upstream error" });
  }
}

/** A fresh translation state for one turn's stream. */
export function agentStreamState(): AgentStreamState {
  return { events: [], text: new Map(), verdict: undefined };
}

/** The events one frame's payload produced, in arrival order. */
export function translateChunk(state: AgentStreamState, payload: string): readonly AgentStreamEvent[] {
  const chunk = parseUiMessageChunk(payload);
  if (chunk === undefined) return [];
  const before = state.events.length;
  foldUiMessageChunk(state, chunk);
  return state.events.slice(before);
}

/** One frame's `data:` lines joined — empty when the frame carries none (heartbeats, comments). */
export function framePayload(frame: string): string | undefined {
  const payload = frame.split("\n").filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart()).join("\n");
  return payload === "" ? undefined : payload;
}

/** How a non-2xx `POST /v1/chat` answer classifies into the v2 stream error enum. */
export function agentErrorCode(status: number, bodyCode: string | undefined): "rate_limited" | "invalid_input" | "upstream_unavailable" {
  const quotaish = bodyCode !== undefined && /quota|budget|limit/u.test(bodyCode);
  if (status === 429 || ((status === 403 || status === 402) && quotaish)) return "rate_limited";
  if (status === 422 || status === 400) return "invalid_input";
  return "upstream_unavailable";
}

/** The typed in-band failure an agent stream error event becomes. */
export function agentFailurePart(message: string): SessionStreamPartV2 {
  return { type: "session_error", code: "upstream_unavailable", message, retryable: true };
}
