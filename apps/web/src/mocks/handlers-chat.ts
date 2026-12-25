import {
  ConversationListRow,
  GetSessionHistoryResponse,
  ByokProbeResponse,
} from "@animichi/contract";
import { TURNSTILE_VERIFY_PATH } from "@animichi/contract/constants";
import { http, HttpResponse } from "msw";
import type { JsonBodyType } from "msw";
import {
  MOCK_CONVERSATION_ID,
  buildMockItinerary,
  mockPoints,
} from "./data";
import type { StoredChatMessage, StoredChatSession } from "./chat-store";
import { mockChatMessages, mockChatSessions, saveMockChatTurn, validHistory } from "./chat-store";
import {
  DEFAULT_POINT_IDS,
  chatEnvelope,
  chatSse,
  resolveTurn,
  routeWire,
  searchResults,
} from "./chat-response";
import { jsonHeaders } from "./http";
import type { StreamIntent, StreamRequest, TurnBody } from "./wire";

const ROUTE_PATTERN = /ルート|巡礼|プラン|周る|巡る|plan a pilgrimage|itinerary|route/i;
const UJI_CREATED_AT = "2026-10-04T08:00:00.000Z";
const SUZUME_CREATED_AT = "2026-09-20T10:00:00.000Z";

function sseResponse(text: string, headers: Record<string, string>): HttpResponse<string> {
  return new HttpResponse(text, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache", "x-vercel-ai-ui-message-stream": "v1", ...headers },
  });
}

function textOfPart(part: unknown): string[] {
  if (typeof part !== "object" || part === null) return [];
  const text = (part as { text?: unknown }).text;
  return typeof text === "string" ? [text] : [];
}

function partsText(message: unknown): string {
  if (typeof message !== "object" || message === null) return "";
  const parts = (message as { parts?: unknown }).parts;
  if (!Array.isArray(parts)) return "";
  return parts.flatMap(textOfPart).join(" ");
}

function messagesOf(body: unknown): unknown[] {
  if (typeof body !== "object" || body === null) return [];
  const messages = (body as Record<string, unknown>).messages;
  return Array.isArray(messages) ? messages : [];
}

function queryOf(body: unknown): string {
  return partsText(messagesOf(body).at(-1));
}

function historyOf(body: unknown): readonly string[] {
  return messagesOf(body).slice(0, -1).reverse().map(partsText).filter((text) => text !== "");
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function selectedIds(body: unknown): readonly string[] {
  if (typeof body !== "object" || body === null) return [];
  const selected = (body as Record<string, unknown>).selected_point_ids;
  return Array.isArray(selected) ? selected.filter(isString) : [];
}

function readTurn(body: unknown): TurnBody {
  return { query: queryOf(body), history: historyOf(body), selected: selectedIds(body) };
}

function requestIntent(turn: TurnBody): StreamIntent {
  if (turn.selected.length > 0) return "plan_selected";
  return ROUTE_PATTERN.test(turn.query) ? "plan_route" : "search_bangumi";
}

function storedHistory(sessionId: string): readonly string[] {
  return mockChatMessages(sessionId, seedChatStore).map((message) => message.content).reverse();
}

function buildStreamRequest(request: Request, turn: TurnBody): StreamRequest {
  const sessionId = request.headers.get("x-session-id") ?? MOCK_CONVERSATION_ID;
  const turnId = request.headers.get("x-turn-id") ?? globalThis.crypto.randomUUID();
  return {
    query: turn.query, history: [...turn.history, ...storedHistory(sessionId)], intent: requestIntent(turn),
    pointIds: turn.selected, sessionId, operationId: `op-${turnId}`,
  };
}

function ujiResponse(): Record<string, unknown> {
  const message = "宇治の聖地を巡る徒歩ルートをまとめました。";
  const itinerary = buildMockItinerary(DEFAULT_POINT_IDS);
  return { intent: "plan_route", success: true, status: "ok", message, data: { results: searchResults("12345"), itinerary: routeWire(itinerary) }, ui: null, generated_title: "宇治の聖地巡礼" };
}

function suzumeResponse(): Record<string, unknown> {
  const message = "九州の聖地を2件見つけました。";
  return { intent: "search_bangumi", success: true, status: "ok", message, data: { results: searchResults("1002") }, ui: null, generated_title: "九州の扉" };
}

function userRow(content: string, createdAt: string): StoredChatMessage {
  return { role: "user", content, created_at: createdAt };
}

function assistantRow(operationId: string, content: string, createdAt: string, responseData: Record<string, unknown>): StoredChatMessage {
  return { role: "assistant", operation_id: operationId, content, response_data: responseData, created_at: createdAt };
}

function ujiMessages(): StoredChatMessage[] {
  return [
    userRow("響け！ユーフォニアムの聖地を巡るルートを作って", UJI_CREATED_AT),
    assistantRow("op-seed-uji", "宇治の聖地を巡る徒歩ルートをまとめました。", "2026-10-04T08:00:05.000Z", ujiResponse()),
  ];
}

function suzumeMessages(): StoredChatMessage[] {
  return [
    userRow("すずめの戸締まりの舞台は？", SUZUME_CREATED_AT),
    assistantRow("op-seed-suzume", "九州の聖地を2件見つけました。", "2026-09-20T10:00:05.000Z", suzumeResponse()),
  ];
}

function seedUjiSession(): StoredChatSession {
  return {
    session_id: MOCK_CONVERSATION_ID, title: "宇治の聖地巡礼", first_query: "響け！ユーフォニアムの聖地を教えて",
    created_at: "2026-10-04T08:00:00.000Z", updated_at: "2026-10-04T08:30:00.000Z", messages: ujiMessages(),
  };
}

function seedSuzumeSession(): StoredChatSession {
  return {
    session_id: "s-suzume", title: "九州の扉をたどる", first_query: "すずめの戸締まりの舞台は？",
    created_at: SUZUME_CREATED_AT, updated_at: "2026-09-20T10:05:00.000Z", messages: suzumeMessages(),
  };
}

function seedChatStore() {
  return { sessions: { [MOCK_CONVERSATION_ID]: seedUjiSession(), "s-suzume": seedSuzumeSession() } };
}

function conversationRow(session: StoredChatSession) {
  return { session_id: session.session_id, title: session.title, first_query: session.first_query, created_at: session.created_at, updated_at: session.updated_at };
}

function isConversationRow(row: unknown): boolean {
  return ConversationListRow.safeParse(row).success;
}

function conversationRows() {
  return mockChatSessions(seedChatStore).map(conversationRow).filter(isConversationRow);
}

function conversationsResponse(): HttpResponse<JsonBodyType> {
  return HttpResponse.json(conversationRows(), { headers: jsonHeaders });
}

function idleStream(): HttpResponse<null> {
  return new HttpResponse(null, { status: 204 });
}

function historyMessages(sessionId: string): GetSessionHistoryResponse["messages"] {
  return validHistory(mockChatMessages(sessionId, seedChatStore));
}

function historyResponse(sessionId: string): HttpResponse<JsonBodyType> {
  const payload = { revision: 1, next_offset: null, run: null, messages: historyMessages(sessionId) };
  return HttpResponse.json(GetSessionHistoryResponse.parse(payload), { headers: jsonHeaders });
}

async function handleChat({ request }: { request: Request }): Promise<HttpResponse<string>> {
  const body: unknown = await request.json().catch(() => ({}));
  const stream = buildStreamRequest(request, readTurn(body));
  const resolved = resolveTurn(stream);
  const envelope = chatEnvelope(stream, resolved);
  saveMockChatTurn({ sessionId: stream.sessionId, operationId: stream.operationId, query: stream.query, envelope, seed: seedChatStore });
  return sseResponse(chatSse(stream, resolved, envelope), { "x-operation-id": stream.operationId, "x-session-id": stream.sessionId });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const adoptHandler = (): HttpResponse<JsonBodyType> => HttpResponse.json({ adopted: 1, noop_class: null }, { headers: jsonHeaders });
const probeHandler = (): HttpResponse<JsonBodyType> => HttpResponse.json(ByokProbeResponse.parse({ vision: true, reachable: true, error_code: null }), { headers: jsonHeaders });
const turnstileHandler = (): HttpResponse<JsonBodyType> => HttpResponse.json({ ok: true }, { headers: jsonHeaders });
const historyHandler = ({ params }: { params: Record<string, string | readonly string[]> }) => historyResponse(String(params.sessionId));

function sessionResourceHandlers(origin: string) {
  return [
    http.post(`${origin}/v1/sessions/adopt`, adoptHandler),
    http.post(`${origin}/v1/byok/probe`, probeHandler),
    http.post(`${origin}${TURNSTILE_VERIFY_PATH}`, turnstileHandler),
  ];
}

/* The v4 workbench's v2 session protocol (FE-T4): the replay stream answers
 * one inert frame and closes — a fresh session has nothing to replay — and
 * the auth status reads signed-out, which is the honest posture of a mock
 * lane with no account. Text turns already ride the `/v1/chat` handler
 * above, exactly as production translates them. */
function v2ReplayStream(): HttpResponse<string> {
  const frame = `data: ${JSON.stringify({ type: "fox_stage", stage: "recognizing" })}\n\n`;
  return new HttpResponse(frame, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" } });
}

/* The lane the agent-turn pump posts the fox's chosen Points into: without
 * this handler a `/v1/chat` turn that CARRIES an itinerary 404s mid-plan
 * and the draft pane hangs in its loading skeleton forever (r2 capture
 * evidence). The mock answers the one frame the lane grammar needs — the
 * curated draft over the requested points — then closes. */
const CURATED_WALK_MINUTES = [12, 9, 8, 18] as const;
const CURATED_DWELL_MINUTES = 15;

function mockCuratedStops(pointIds: readonly string[]): { stops: unknown[]; totalPointCount: number } {
  const itinerary = buildMockItinerary(pointIds);
  const stops = itinerary.ordered_points.map((point, index) => ({
    group: { groupId: `group-${point.id}`, anchorPointId: point.id, points: [point],
      swapCandidates: mockPoints.filter((candidate) => candidate.bangumi_id === point.bangumi_id && candidate.id !== point.id).slice(0, 3) },
    duration: { transitMinutes: 0, walkMinutes: CURATED_WALK_MINUTES[index % CURATED_WALK_MINUTES.length] ?? 12, dwellMinutes: CURATED_DWELL_MINUTES },
  }));
  return { stops, totalPointCount: itinerary.ordered_points.length };
}

async function v2LanePlanStream({ request }: { request: Request }): Promise<HttpResponse<string>> {
  const body: unknown = await request.json().catch(() => ({}));
  const requested = isRecord(body) && isRecord(body.request) && Array.isArray(body.request.pointIds) ? body.request.pointIds.filter((id): id is string => typeof id === "string") : [];
  const pointIds = requested.length > 0 ? requested : DEFAULT_POINT_IDS;
  const curated = mockCuratedStops(pointIds);
  const draft = { type: "itinerary_draft", draftId: `draft-${globalThis.crypto.randomUUID()}`, stops: curated.stops, duration: { transitMinutes: 0, walkMinutes: 47, dwellMinutes: 60 }, totalPointCount: curated.totalPointCount };
  const frames = [draft, { type: "fox_stage", stage: "curating" }].map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("");
  return new HttpResponse(frames, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" } });
}

function v2AuthStatus(): HttpResponse<JsonBodyType> {
  return HttpResponse.json({ status: "signed_out" }, { headers: jsonHeaders });
}

function v1ConversationHandlers(origin: string) {
  return [
    http.post(`${origin}/v1/chat`, handleChat),
    http.get(`${origin}/v1/conversations`, conversationsResponse),
    http.get(`${origin}/v1/conversations/:sessionId/stream`, idleStream),
    http.get(`${origin}/v1/conversations/:sessionId/messages`, historyHandler),
  ];
}

/** Chat, session history, adoption, BYOK, and the v2 workbench protocol. */
export function chatResourceHandlers(origin: string) {
  return [
    ...v1ConversationHandlers(origin),
    http.get(`${origin}/v1/v2/sessions/:sessionId/stream`, v2ReplayStream),
    http.post(`${origin}/v1/v2/sessions/:sessionId/stream`, v2LanePlanStream),
    http.get(`${origin}/v1/v2/auth/status`, v2AuthStatus),
    ...sessionResourceHandlers(origin),
  ];
}
