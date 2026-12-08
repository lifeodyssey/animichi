import { ChatResponseDataPart } from "@animichi/contract";
import type { Point } from "@animichi/contract/models";
import type { z } from "zod";
import { RouteDetails } from "./pilgrimage-projection.ts";
/** Server-authored answers that end a turn whose work cannot progress. Unsupported locales read the English copy. */
const COPY_LOCALES = ["en", "ja", "zh"] as const;
type CopyLocale = (typeof COPY_LOCALES)[number];
const SYNCING: Record<CopyLocale, string> = {
  en: "This work is still syncing. The spots found so far are shown, but route planning is not ready yet; try again later.",
  ja: "この作品はまだ同期中です。見つかったスポットを表示していますが、ルート作成はまだできません。しばらくしてからもう一度お試しください。",
  zh: "这部作品仍在同步中。已显示目前找到的地点，但暂时不能规划路线，请稍后重试。",
};
const NONE: Record<CopyLocale, string> = {
  en: "This work is still syncing and no spots are ready yet; try again later.",
  ja: "この作品はまだ同期中で、スポットがまだ用意できていません。しばらくしてからもう一度お試しください。",
  zh: "这部作品仍在同步中，地点还没有准备好，请稍后再来。",
};
const FOUND: Record<CopyLocale, string> = {
  en: "Here are the spots found for this work.",
  ja: "この作品で見つかった聖地はこちらです。",
  zh: "这是为这部作品找到的地点。",
};
const ROUTE: Record<CopyLocale, string> = {
  en: "Here is the planned route. It covers only the work that finished syncing; the rest is still syncing, so try again later.",
  ja: "作成したルートはこちらです。同期が完了した作品のみが含まれており、残りの作品はまだ同期中です。しばらくしてからもう一度お試しください。",
  zh: "这是已规划好的路线。路线只覆盖已完成同步的作品，其余仍在同步中，请稍后再试。",
};
function copyLocale(locale: string): CopyLocale {
  return COPY_LOCALES.find((known) => known === locale) ?? "en";
}
/** The user-facing answer that ends a turn blocked on a partially synced work. */
export function partialClosureAnswer(locale: string, rows: Point[]): ChatResponseDataPart {
  return rows.length
    ? ChatResponseDataPart.parse({ intent: "search_bangumi", success: true, message: SYNCING[copyLocale(locale)],
        data: { results: { kind: "bangumi", rows, row_count: rows.length, status: "partial" } } })
    : ChatResponseDataPart.parse({ intent: "general_qa", success: true, message: NONE[copyLocale(locale)], data: {} });
}
/** The answer for a turn that ended with only fully synced search results to show. */
export function foundClosureAnswer(locale: string, kind: "bangumi" | "nearby", rows: Point[]): ChatResponseDataPart {
  return ChatResponseDataPart.parse({ intent: kind === "nearby" ? "search_nearby" : "search_bangumi", success: true,
    message: FOUND[copyLocale(locale)], data: { results: { kind, rows, row_count: rows.length } } });
}
/** The answer for a turn that already planned a route; the still-syncing work is acknowledged in the copy. */
export function routeClosureAnswer(locale: string, itinerary: z.infer<typeof RouteDetails>["itinerary"]): ChatResponseDataPart {
  return ChatResponseDataPart.parse({ intent: "plan_route", success: true, message: ROUTE[copyLocale(locale)],
    data: { itinerary } });
}
