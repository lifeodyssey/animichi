import type { Locale } from "../../src/i18n/locales";
import type { HistoryEntry } from "../../src/features/chat/use-conversation-history";
import type { ChatDataPart } from "@animichi/contract";
import { fullRoutePart, parsePart, searchPart, ujiSpots } from "../chat-cards/fixtures";

const COPY = {
  zh: { first: "想看看宇治的取景地，再安排半天巡礼。", second: "把这两处排进路线，从宇治桥出发。", twoStop: "先排宇治桥和京阪宇治站这两处。", threeStop: "那就把宇治神社也加进来，排成三站的半日路线。" },
  en: { first: "I’d like to see the Uji locations, then plan a half-day visit.", second: "Put these two on a route starting from Uji Bridge.", twoStop: "Here is a two-stop route: Uji Bridge and Keihan Uji Station.", threeStop: "Then add Uji Shrine as well — here is the three-stop half-day route." },
  ja: { first: "宇治のロケ地を見てから、半日の巡礼を考えたい。", second: "この2か所を宇治橋からのルートに入れて。", twoStop: "宇治橋と京阪宇治駅の2か所を巡るルートです。", threeStop: "では宇治神社も加えて、3か所の半日ルートにしました。" },
} as const;

function rowsOf(ids: readonly string[]) {
  return ujiSpots.filter((spot) => ids.includes(spot.id)).map((spot) => ({
    id: spot.id, name: spot.name, lat: spot.coord?.lat, lng: spot.coord?.lng, city: spot.city,
    screenshot_url: spot.screenshotUrl ?? "", episode: spot.ep ?? -1,
  }));
}

function twoStopRoute(message: string) {
  const rows = rowsOf(["uji-bridge", "keihan-uji"]);
  return parsePart({
    intent: "plan_selected", success: true, status: "ok", message,
    data: { itinerary: { ordered_points: rows, point_count: rows.length, total_walk_minutes: 12 } },
  });
}

function threeStopRoute(message: string) {
  return parsePart({ ...fullRoutePart, message });
}

/** Authored replay fixtures in the shape the restored history API returns: the
 * scrubbed structured answer rides each assistant entry, so the replay is the
 * same card the stream showed, never a reconstruction. */
export function historyReplayFixtures(locale: Locale): readonly HistoryEntry[] {
  const copy = COPY[locale];
  const search = parsePart(searchPart);
  return [
    { id: "request-search", role: "user", content: copy.first },
    { id: "search-result", role: "assistant", content: search.message ?? "", responseData: search },
    { id: "request-route", role: "user", content: copy.second },
    { id: "route-result", role: "assistant", content: twoStopRoute(copy.twoStop).message ?? "", responseData: twoStopRoute(copy.twoStop) },
  ];
}

/** Two genuinely different versions of the route document — the earlier two-stop
 * selection wears the badge once the three-stop route follows it. */
type RouteReplay = [string, string, ChatDataPart?];

function replayRow([id, content, responseData]: RouteReplay): HistoryEntry {
  return { id, role: responseData ? "assistant" : "user", content, ...(responseData ? { responseData } : {}) };
}

function supersededRows(copy: (typeof COPY)[Locale]): RouteReplay[] {
  return [
    ["request-route", copy.second, undefined],
    ["earlier-route", twoStopRoute(copy.twoStop).message ?? "", twoStopRoute(copy.twoStop)],
    ["ask-more", copy.first, undefined],
    ["latest-route", threeStopRoute(copy.threeStop).message ?? "", threeStopRoute(copy.threeStop)],
  ];
}

export function supersededHistoryFixtures(locale: Locale): readonly HistoryEntry[] {
  return supersededRows(COPY[locale]).map(replayRow);
}
