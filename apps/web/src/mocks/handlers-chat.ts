import {
  ChatResponseDataPart,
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
  mockAnimeOverviews,
  mockPoints,
} from "./data";
import { jsonHeaders } from "./http";
import type {
  ChatDataWire,
  ChatEnvelopeWire,
  ItineraryShape,
  ItineraryWire,
  SearchResultsWire,
  StreamIntent,
  StreamRequest,
  TurnBody,
} from "./wire";


const BANGUMI_PATTERN = /ユーフォ|上低音|宇治|euphonium/i;
const ROUTE_PATTERN = /ルート|巡礼|プラン|周る|巡る|plan a pilgrimage|itinerary|route/i;
const DEFAULT_POINT_IDS = ["uji-keihan", "uji-bridge", "uji-shrine", "uji-daikichiyama"] as const;
const UJI_CREATED_AT = "2026-10-04T08:00:00.000Z";
const SUZUME_CREATED_AT = "2026-09-20T10:00:00.000Z";

function searchResults(bangumiId: string): SearchResultsWire {
  const rows = mockPoints.filter((point) => point.bangumi_id === bangumiId);
  const region = mockAnimeOverviews[bangumiId]?.circles[0]?.region ?? "全国";
  const title = `${rows[0]?.title ?? "聖地"} — ${region}の巡礼地`;
  return { kind: "bangumi", bangumi_id: bangumiId, title, row_count: rows.length, status: "ok", strategy: "exact", rows };
}

function routeWire(itinerary: ItineraryShape): ItineraryWire {
  return {
    ordered_points: itinerary.ordered_points, point_count: itinerary.point_count,
    timed_itinerary: itinerary.timed_itinerary, status: "ok",
    total_walk_minutes: itinerary.timed_itinerary.total_minutes,
  };
}

function routeData(pointIds: readonly string[]): ChatDataWire {
  const itinerary = buildMockItinerary(pointIds);
  const bangumiId = itinerary.ordered_points[0]?.bangumi_id ?? "12345";
  return { results: searchResults(bangumiId), itinerary: routeWire(itinerary) };
}

function searchData(bangumiId: string): ChatDataWire {
  return { results: searchResults(bangumiId) };
}

function toolFramesFor(toolCallId: string, toolName: string, input: unknown, output: unknown) {
  return [
    { type: "tool-input-start", toolCallId, toolName },
    { type: "tool-input-available", toolCallId, toolName, input },
    { type: "tool-output-available", toolCallId, output },
  ];
}

function selectToolFrames(): unknown[] {
  return toolFramesFor("call-select", "plan_selected", {}, { point_count: 3 });
}

function searchToolFrames(query: string): unknown[] {
  const bangumi = BANGUMI_PATTERN.test(query) ? "12345" : "1001";
  return [
    ...toolFramesFor("call-anime", "resolve_anime", { query }, { bangumi_id: bangumi }),
    ...toolFramesFor("call-search", "search_bangumi", { bangumi_id: bangumi }, { row_count: 5 }),
    ...toolFramesFor("call-route", "plan_route", { bangumi_id: bangumi }, { point_count: 4 }),
  ];
}

function toolFrames(query: string, recompute: boolean): unknown[] {
  if (recompute) return selectToolFrames();
  return searchToolFrames(query);
}

function sse(frames: readonly unknown[]): string {
  return frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n";
}

function envelopeMessage(intent: StreamIntent): string {
  if (intent === "search_bangumi") return "宇治の聖地を5件見つけました。気になるスポットからルートを作れます。";
  return "宇治の聖地を巡る徒歩ルートをまとめました。そのまま保存できます。";
}

function chatData(intent: StreamIntent, pointIds: readonly string[]): ChatDataWire {
  if (intent === "search_bangumi") return searchData("12345");
  return routeData(pointIds);
}

function chatEnvelope(request: StreamRequest): ChatEnvelopeWire {
  const envelope: ChatEnvelopeWire = {
    intent: request.intent, success: true, status: "ok", message: envelopeMessage(request.intent),
    data: chatData(request.intent, request.pointIds), session_id: request.sessionId, revision: 1,
    generated_title: "宇治の聖地巡礼",
  };
  ChatResponseDataPart.parse(envelope);
  return envelope;
}

function streamFrames(request: StreamRequest): unknown[] {
  return [
    { type: "start", messageId: request.operationId }, { type: "start-step" },
    ...toolFrames(request.query, request.intent === "plan_selected"),
    { type: "data-response", id: "response", data: { intent: request.intent } },
    { type: "data-response", id: "response", data: chatEnvelope(request) },
    { type: "finish-step" }, { type: "finish", finishReason: "stop" },
  ];
}

function chatSse(request: StreamRequest): string {
  return sse(streamFrames(request));
}

function sseResponse(text: string, headers: Record<string, string>): HttpResponse<string> {
  return new HttpResponse(text, {
    headers: {
      "content-type": "text/event-stream", "cache-control": "no-cache",
      "x-vercel-ai-ui-message-stream": "v1", ...headers,
    },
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

function queryOf(body: unknown): string {
  if (typeof body !== "object" || body === null) return "";
  const messages = (body as Record<string, unknown>).messages;
  if (!Array.isArray(messages)) return "";
  return partsText(messages.at(-1));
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
  return { query: queryOf(body), selected: selectedIds(body) };
}

function requestIntent(turn: TurnBody): StreamIntent {
  if (turn.selected.length > 0) return "plan_selected";
  return ROUTE_PATTERN.test(turn.query) ? "plan_route" : "search_bangumi";
}

function requestPointIds(turn: TurnBody): readonly string[] {
  return turn.selected.length > 0 ? turn.selected : DEFAULT_POINT_IDS;
}

async function handleChat({ request }: { request: Request }): Promise<HttpResponse<string>> {
  const turn = readTurn(await request.json().catch(() => ({})));
  const sessionId = request.headers.get("x-session-id") ?? MOCK_CONVERSATION_ID;
  const operationId = `op-${request.headers.get("x-turn-id") ?? "mock"}`;
  const stream: StreamRequest = { query: turn.query, intent: requestIntent(turn), pointIds: requestPointIds(turn), sessionId, operationId };
  return sseResponse(chatSse(stream), { "x-operation-id": operationId, "x-session-id": sessionId });
}

function conversationRow(sessionId: string, title: string, firstQuery: string, createdAt: string, updatedAt: string) {
  return { session_id: sessionId, title, first_query: firstQuery, created_at: createdAt, updated_at: updatedAt };
}

function isConversationRow(row: unknown): boolean {
  return ConversationListRow.safeParse(row).success;
}

function conversationRows() {
  return [
    conversationRow(MOCK_CONVERSATION_ID, "宇治の聖地巡礼", "響け！ユーフォニアムの聖地を教えて", "2026-10-04T08:00:00.000Z", "2026-10-04T08:30:00.000Z"),
    conversationRow("s-suzume", "九州の扉をたどる", "すずめの戸締まりの舞台は？", "2026-09-20T10:00:00.000Z", "2026-09-20T10:05:00.000Z"),
  ].filter(isConversationRow);
}

function conversationsResponse(): HttpResponse<JsonBodyType> {
  return HttpResponse.json(conversationRows(), { headers: jsonHeaders });
}

function idleStream(): HttpResponse<null> {
  return new HttpResponse(null, { status: 204 });
}

function userRow(content: string, createdAt: string) {
  return { role: "user", content, created_at: createdAt };
}

function assistantRow(operationId: string, content: string, createdAt: string, responseData: Record<string, unknown>) {
  return { role: "assistant", operation_id: operationId, content, response_data: responseData, created_at: createdAt };
}

function ujiResponse(): Record<string, unknown> {
  const message = "宇治の聖地を巡る徒歩ルートをまとめました。";
  return { intent: "plan_route", success: true, status: "ok", message, data: routeData(["uji-keihan", "uji-bridge", "uji-shrine", "uji-daikichiyama"]), ui: null, generated_title: "宇治の聖地巡礼" };
}

function suzumeResponse(): Record<string, unknown> {
  const message = "九州の聖地を2件見つけました。";
  return { intent: "search_bangumi", success: true, status: "ok", message, data: searchData("1002"), ui: null, generated_title: "九州の扉" };
}

function ujiMessages(): unknown[] {
  return [
    userRow("響け！ユーフォニアムの聖地を巡るルートを作って", UJI_CREATED_AT),
    assistantRow("op-seed-uji", "宇治の聖地を巡る徒歩ルートをまとめました。", "2026-10-04T08:00:05.000Z", ujiResponse()),
  ];
}

function suzumeMessages(): unknown[] {
  return [
    userRow("すずめの戸締まりの舞台は？", SUZUME_CREATED_AT),
    assistantRow("op-seed-suzume", "九州の聖地を2件見つけました。", "2026-09-20T10:00:05.000Z", suzumeResponse()),
  ];
}

function historyMessages(sessionId: string): unknown[] {
  return sessionId === "s-suzume" ? suzumeMessages() : ujiMessages();
}

function historyResponse(sessionId: string): HttpResponse<JsonBodyType> {
  const payload = { revision: 1, next_offset: null, run: null, messages: historyMessages(sessionId) };
  return HttpResponse.json(GetSessionHistoryResponse.parse(payload), { headers: jsonHeaders });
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

/** Chat, session history, adoption, and BYOK mock endpoints. */
export function chatResourceHandlers(origin: string) {
  return [
    http.post(`${origin}/v1/chat`, handleChat),
    http.get(`${origin}/v1/conversations`, conversationsResponse),
    http.get(`${origin}/v1/conversations/:sessionId/stream`, idleStream),
    http.get(`${origin}/v1/conversations/:sessionId/messages`, historyHandler),
    ...sessionResourceHandlers(origin),
  ];
}
