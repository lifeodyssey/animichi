import { ChatResponseDataPart, type Point } from "@animichi/contract";
import {
  buildMockItinerary,
  findPoint,
  mockAnimeOverviews,
  mockPopular,
  mockPoints,
} from "./data";
import type {
  ChatDataWire,
  ChatEnvelopeWire,
  ItineraryShape,
  ItineraryWire,
  SearchResultsWire,
  StreamIntent,
  StreamRequest,
} from "./wire";

const DEFAULT_BANGUMI_ID = "12345";
export const DEFAULT_POINT_IDS = ["uji-keihan", "uji-bridge", "uji-shrine", "uji-daikichiyama"] as const;

const BANGUMI_PATTERNS: readonly (readonly [string, RegExp])[] = [
  ["12345", /ユーフォ|上低音|吹响|宇治|euphonium/i],
  ["1001", /君の名は|你的名字|your name|飛騨|飞驒|hida/i],
  ["1002", /すずめ|铃芽|suzume|九州|鹿児島|鹿儿岛|kagoshima/i],
  ["1003", /けいおん|轻音|k-on|滋賀|滋贺|shiga/i],
];

export function explicitBangumiId(text: string): string | undefined {
  return BANGUMI_PATTERNS.find(([, pattern]) => pattern.test(text))?.[0];
}

function firstHistoryBangumi(history: readonly string[]): string | undefined {
  return history.map((text) => explicitBangumiId(text)).find((id): id is string => id !== undefined);
}

function selectedPoint(ids: readonly string[]): Point | undefined {
  return ids.map(findPoint).find((point): point is Point => point !== undefined);
}

function requestedBangumiId(request: StreamRequest): string {
  if (request.intent === "plan_selected") {
    const selected = selectedPoint(request.pointIds);
    if (selected !== undefined) return selected.bangumi_id;
  }
  return explicitBangumiId(request.query) ?? firstHistoryBangumi(request.history) ?? DEFAULT_BANGUMI_ID;
}

export interface WorkMeta {
  readonly id: string;
  readonly title: string;
  readonly routePointIds: readonly string[];
}

export function workMeta(bangumiId: string): WorkMeta {
  const title = mockPopular.find((entry) => entry.bangumi_id === bangumiId)?.title ?? "聖地";
  const routePointIds = mockAnimeOverviews[bangumiId]?.sample_itineraries[0]?.point_ids ?? DEFAULT_POINT_IDS;
  return { id: bangumiId, title, routePointIds };
}

export function searchResults(bangumiId: string): SearchResultsWire {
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

export function routeWire(itinerary: ItineraryShape): ItineraryWire {
  return {
    ...firstWorkFields(itinerary),
    ordered_points: itinerary.ordered_points, point_count: itinerary.point_count,
    timed_itinerary: itinerary.timed_itinerary, status: "ok", total_walk_minutes: walkingMinutes(itinerary),
  };
}

export interface ResolvedTurn {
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
  if (titles.length === 1) return titles.join("");
  const cities = [...new Set(points.map((point) => point.city).filter((city): city is string => typeof city === "string" && city !== ""))];
  return cities.length > 0 ? cities.join("・") : fallback;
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
  const bangumiId = requestedBangumiId(request);
  const work = workMeta(bangumiId);
  const planned = buildMockItinerary(turnRoutePointIds(request, work));
  return { bangumiId, work, planned };
}

export function resolveTurn(request: StreamRequest): ResolvedTurn {
  const { bangumiId, work, planned } = turnContext(request);
  const itinerary = turnItinerary(request.intent, planned);
  const results = searchResults(bangumiId);
  const label = turnLabel(request, planned, work);
  const message = turnMessage(request.intent, label, results, itinerary?.point_count ?? planned.point_count);
  return { bangumiId, label, results, plannedPointCount: planned.point_count, message, title: `${label}の聖地巡礼`, ...(itinerary === undefined ? {} : { itinerary }) };
}

export function routeData(turn: ResolvedTurn): ChatDataWire {
  if (turn.itinerary === undefined) return { results: turn.results };
  return { results: turn.results, itinerary: routeWire(turn.itinerary) };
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
  if (request.intent === "plan_selected") return selectToolFrames(turn.plannedPointCount);
  return searchToolFrames(request, turn);
}

function sse(frames: readonly unknown[]): string {
  return frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n";
}

export function chatEnvelope(request: StreamRequest, turn: ResolvedTurn): ChatEnvelopeWire {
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

export function chatSse(request: StreamRequest, turn: ResolvedTurn, envelope: ChatEnvelopeWire): string {
  return sse(streamFrames(request, turn, envelope));
}
