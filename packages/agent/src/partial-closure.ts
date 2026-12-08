import { ChatResponseDataPart } from "@animichi/contract";
import type { Point } from "@animichi/contract/models";

/**
 * The server-authored answer for a turn blocked on a partially synced work.
 * Unsupported locales read the English copy.
 */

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

function copyLocale(locale: string): CopyLocale {
  return COPY_LOCALES.find((known) => known === locale) ?? "en";
}

/** The user-facing answer that ends a turn blocked on a partially synced work, decided by the owner's stand-in on 2026-12-08. */
export function partialClosureAnswer(locale: string, rows: Point[]): ChatResponseDataPart {
  const message = rows.length ? SYNCING[copyLocale(locale)] : NONE[copyLocale(locale)];
  return ChatResponseDataPart.parse(rows.length
    ? { intent: "search_bangumi", success: true, message, data: { results: { kind: "bangumi", rows, row_count: rows.length, status: "partial" } } }
    : { intent: "general_qa", success: true, message, data: {} });
}
