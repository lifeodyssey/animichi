import {
  ChatResponseDataPart,
  ConversationListRow,
  GetSessionHistoryResponse,
  ByokProbeResponse,
  type Point,
} from "@animichi/contract";
import { TURNSTILE_VERIFY_PATH } from "@animichi/contract/constants";
import { http, HttpResponse } from "msw";
import type { JsonBodyType } from "msw";
import {
  MOCK_CONVERSATION_ID,
  buildMockItinerary,
  findPoint,
  mockAnimeOverviews,
  mockPopular,
  mockPoints,
  MOCK_POINT_IDS_BY_BANGUMI,
} from "./data";
import type { StoredChatMessage, StoredChatSession } from "./chat-store";
import { mockChatMessages, mockChatSessions, saveMockChatTurn, validHistory } from "./chat-store";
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

const DEFAULT_BANGUMI_ID = "12345";
const ROUTE_PATTERN = /ルート|巡礼|プラン|周る|巡る|plan a pilgrimage|itinerary|route/i;
const DEFAULT_POINT_IDS = ["uji-keihan", "uji-bridge", "uji-shrine", "uji-daikichiyama"] as const;
const UJI_CREATED_AT = "2026-10-04T08:00:00.000Z";
const SUZUME_CREATED_AT = "2026-09-20T10:00:00.000Z";

const BANGUMI_PATTERNS: readonly (readonly [string, RegExp])[] = [
  ["12345", /ユーフォ|上低音|吹响|宇治|euphonium/i],
  ["1001", /君の名は|你的名字|your name|飛騨|飞驒|hida/i],
  ["1002", /すずめ|铃芽|suzume|九州|鹿児島|鹿儿岛|kagoshima/i],
  ["1003", /けいおん|轻音|k-on|滋賀|滋贺|shiga/i],
];

function resolveBangumiId(query: string): string {
  return BANGUMI_PATTERNS.find(([, pattern]) => pattern.test(query))?.[0] ?? DEFAULT_BANGUMI_ID;
}

interface WorkMeta {
  readonly id: string;
  readonly title: string;
  readonly routePointIds: readonly string[];
}

function workMeta(bangumiId: string): WorkMeta {
  const title = mockPopular.find((entry) => entry.bangumi_id === bangumiId)?.title ?? "聖地";
  const routePointIds = mockAnimeOverviews[bangumiId]?.sample_itineraries[0]?.point_ids
    ?? MOCK_POINT_IDS_BY_BANGUMI[bangumiId] ?? DEFAULT_POINT_IDS;
  return { id: bangumiId, title, routePointIds };
}

function searchResults(bangumiId: string): SearchResultsWire {
  const rows = mockPoints.filter((point) => point.bangumi_id === bangumiId);
  const region = mockAnimeOverviews[bangumiId]?.circles[0]?.region ?? "全国";
  const title = `${rows[0]?.title ?? "聖地"} — ${region}の巡礼地`;
  return { kind: "bangumi", bangumi_id: bangumiId, title, row_count: rows.length, status: "ok", strategy: "exact", rows };
}

function walkingMinutes(itinerary: ItineraryShape): number {
  return itinerary.timed_itinerary.legs
    .filter((leg) => leg.mode === "walk")
    .reduce((total, leg) => total + leg.duration_minutes, 0);
}

function firstWorkFields(itinerary: ItineraryShape): Pick<ItineraryWire, "anime_title" | "anime_title_cn" | "cover_url"> {
  const first = itinerary.ordered_points[0];
  return {
    ...(first?.title === undefined ? {} : { anime_title: first.title }),
    ...(first?.title_cn === undefined ? {} : { anime_title_cn: first.title_cn }),
    ...(first?.cover_url === undefined ? {} : { cover_url: first.cover_url }),
  };
}

function routeWire(itinerary: ItineraryShape): ItineraryWire {
  return {
    ...firstWorkFields(itinerary),
    ordered_points: itinerary.ordered_points, point_count: itinerary.point_count,
    timed_itinerary: itinerary.timed_itinerary, status: "ok", total_walk_minutes: walkingMinutes(itinerary),
  };
}

interface ResolvedTurn {
  readonly bangumiId: string;
  readonly label: string;
  readonly results: SearchResultsWire;
  readonly itinerary?: ItineraryShape;
  readonly plannedPointCount: number;
  readonly message: string;
  readonly title: string;
}

function pointsLabel(points: readonly { readonly title?: string | undefined; readonly city?: string | undefined }[], fallback: string): string {
  const titles = [...new Set(points.map((point) => point.title).filter((title): title is string => typeof title === "string" && title !== ""))];
  if (titles.length === 1) return titles[0] ?? fallback;
  const cities = [...new Set(points.map((point) => point.city).filter((city): city is string => typeof city === "string" && city !== ""))];
  return cities.length > 0 ? cities.join("・") : fallback;
}

function selectedPoints(ids: readonly string[]): Point[] {
  return ids.map(findPoint).filter((point): point is Point => point !== undefined);
}

function turnRoutePointIds(request: StreamRequest, work: WorkMeta): readonly string[] {
  return request.intent === "plan_selected" ? request.pointIds : work.routePointIds;
}

function turnItinerary(intent: StreamIntent, planned: ItineraryShape): ItineraryShape | undefined {
  return intent === "plan_selected" || intent === "plan_route" ? planned : undefined;
}

function turnMessage(intent: StreamIntent, label: string, results: SearchResultsWire, count: number): string {
  if (intent === "search_bangumi") return `${label}の聖地を${String(results.row_count)}件見つけました。気になるスポットからルートを作れます。`;
  if (intent === "plan_selected") return `${label}で選んだ${String(count)}か所を巡る徒歩ルートをまとめました。そのまま保存できます。`;
  return `${label}の聖地を巡る徒歩ルートをまとめました。そのまま保存できます。`;
}

function turnLabel(request: StreamRequest, planned: ItineraryShape, work: WorkMeta): string {
  return request.intent === "plan_selected" ? pointsLabel(planned.ordered_points, work.title) : work.title;
}

function turnContext(request: StreamRequest) {
  const selected = request.intent === "plan_selected" ? selectedPoints(request.pointIds) : [];
  const bangumiId = selected[0]?.bangumi_id ?? resolveBangumiId(request.query);
  const work = workMeta(bangumiId);
  const planned = buildMockItinerary(turnRoutePointIds(request, work));
  return { bangumiId, work, planned };
}

function resolveTurn(request: StreamRequest): ResolvedTurn {
  const { bangumiId, work, planned } = turnContext(request);
  const itinerary = turnItinerary(request.intent, planned);
  const results = searchResults(bangumiId);
  const label = turnLabel(request, planned, work);
  const message = turnMessage(request.intent, label, results, itinerary?.point_count ?? planned.point_count);
  return { bangumiId, label, results, plannedPointCount: planned.point_count, message, title: `${label}の聖地巡礼`, ...(itinerary === undefined ? {} : { itinerary }) };
}

function routeData(turn: ResolvedTurn): ChatDataWire {
  if (turn.itinerary === undefined) return { results: turn.results };
  return { results: turn.results, itinerary: routeWire(turn.itinerary) };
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

function selectToolFrames(pointCount: number): unknown[] {
  return toolFramesFor("call-select", "plan_selected", {}, { point_count: pointCount });
}

function searchToolFrames(request: StreamRequest, turn: ResolvedTurn): unknown[] {
  return [
    ...toolFramesFor("call-anime", "resolve_anime", { query: request.query }, { bangumi_id: turn.bangumiId }),
    ...toolFramesFor("call-search", "search_bangumi", { bangumi_id: turn.bangumiId }, { row_count: turn.results.row_count }),
    ...toolFramesFor("call-route", "plan_route", { bangumi_id: turn.bangumiId }, { point_count: turn.plannedPointCount }),
  ];
}

function toolFrames(request: StreamRequest, turn: ResolvedTurn): unknown[] {
  if (request.intent === "plan_selected") return selectToolFrames(turn.itinerary?.point_count ?? 0);
  return searchToolFrames(request, turn);
}

function sse(frames: readonly unknown[]): string {
  return frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n";
}

function chatEnvelope(request: StreamRequest, turn: ResolvedTurn): ChatEnvelopeWire {
  const envelope: ChatEnvelopeWire = {
    intent: request.intent, success: true, status: "ok", message: turn.message,
    data: routeData(turn), session_id: request.sessionId, revision: 1, generated_title: turn.title,
  };
  ChatResponseDataPart.parse(envelope);
  return envelope;
}

function streamFrames(request: StreamRequest, turn: ResolvedTurn, envelope: ChatEnvelopeWire): unknown[] {
  return [
    { type: "start", messageId: request.operationId }, { type: "start-step" },
    ...toolFrames(request, turn),
    { type: "data-response", id: "response", data: { intent: request.intent } },
    { type: "data-response", id: "response", data: envelope },
    { type: "finish-step" }, { type: "finish", finishReason: "stop" },
  ];
}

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

function buildStreamRequest(request: Request, turn: TurnBody): StreamRequest {
  const sessionId = request.headers.get("x-session-id") ?? MOCK_CONVERSATION_ID;
  const turnId = request.headers.get("x-turn-id") ?? globalThis.crypto.randomUUID();
  return { query: turn.query, intent: requestIntent(turn), pointIds: turn.selected, sessionId, operationId: `op-${turnId}` };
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

function userRow(content: string, createdAt: string): StoredChatMessage {
  return { role: "user", content, created_at: createdAt };
}

function assistantRow(operationId: string, content: string, createdAt: string, responseData: Record<string, unknown>): StoredChatMessage {
  return { role: "assistant", operation_id: operationId, content, response_data: responseData, created_at: createdAt };
}

function ujiResponse(): Record<string, unknown> {
  const message = "宇治の聖地を巡る徒歩ルートをまとめました。";
  const itinerary = buildMockItinerary(DEFAULT_POINT_IDS);
  return { intent: "plan_route", success: true, status: "ok", message, data: { results: searchResults("12345"), itinerary: routeWire(itinerary) }, ui: null, generated_title: "宇治の聖地巡礼" };
}

function suzumeResponse(): Record<string, unknown> {
  const message = "九州の聖地を2件見つけました。";
  return { intent: "search_bangumi", success: true, status: "ok", message, data: searchData("1002"), ui: null, generated_title: "九州の扉" };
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
  return sseResponse(sse(streamFrames(stream, resolved, envelope)), { "x-operation-id": stream.operationId, "x-session-id": stream.sessionId });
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
