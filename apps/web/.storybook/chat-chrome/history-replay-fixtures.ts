import type { Locale } from "../../src/i18n/locales";
import type { HistoryEntry } from "../../src/features/chat/use-conversation-history";
import { fullRoutePart, parsePart, searchPart } from "../chat-cards/fixtures";

const COPY = {
  zh: { first: "想看看宇治的取景地，再安排半天巡礼。", second: "把这两处排进路线，从宇治桥出发。" },
  en: { first: "I’d like to see the Uji locations, then plan a half-day visit.", second: "Put these two on a route starting from Uji Bridge." },
  ja: { first: "宇治のロケ地を見てから、半日の巡礼を考えたい。", second: "この2か所を宇治橋からのルートに入れて。" },
} as const;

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
    { id: "route-result", role: "assistant", content: fullRoutePart.message ?? "", responseData: fullRoutePart },
  ];
}

/** Two versions of the route document: the earlier one wears the badge. */
export function supersededHistoryFixtures(locale: Locale): readonly HistoryEntry[] {
  const entries = historyReplayFixtures(locale);
  const earlier = parsePart({ ...fullRoutePart, data: { itinerary: { ordered_points: [], point_count: 2 } }, message: fullRoutePart.message });
  return [...entries.slice(0, 3),
    { id: "earlier-route", role: "assistant", content: earlier.message ?? "", responseData: earlier },
    ...entries.slice(3)];
}
