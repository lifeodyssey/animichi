/**
 * Colocated trilingual copy of the field-walk composition and the Senbon
 * Torii welcome (ja/zh/en). Actionable copy is localized per locale;
 * Japanese proper nouns (place names, the wordmark, the hanko) stay Japanese
 * and carry `lang="ja"` at render. Lives inside the module so FE-T3B never
 * edits a shared copy file a sibling Wave-3 ticket owns.
 */

export type WalkLocale = "ja" | "zh" | "en";

/** Reads the Storybook toolbar locale globals into a walk locale. */
export function walkLocaleOf(globals: unknown): WalkLocale {
  const locale = typeof globals === "object" && globals !== null ? (globals as Record<string, unknown>).locale : undefined;
  return locale === "zh" || locale === "en" ? locale : "ja";
}

export const WALK_COPY = {
  routeTitleFallback: { ja: "巡礼の道", zh: "巡礼之路", en: "Pilgrimage walk" },
  onlineLabel: { ja: "オンライン", zh: "在线", en: "Online" },
  offlineQueuedPrefix: { ja: "オフライン · 同期待ち", zh: "离线 · 待同步", en: "Offline · queued" },
  offlineQueuedSuffix: { ja: "件", zh: "条", en: "" },
  connectivityPillLabel: { ja: "通信状態", zh: "联网状态", en: "Connectivity" },
  walkBarLabel: { ja: "巡礼の進行", zh: "巡礼进度", en: "Walk progress" },
  stopSwitcherLabel: { ja: "立ち寄り場所", zh: "停靠地点", en: "Stops" },
  arrivalNearbyLabel: { ja: "現地付近", zh: "已到附近", en: "Arrived nearby" },
  distanceSuffix: { ja: "m", zh: "米", en: "m" },
  addFieldPhotoLabel: { ja: "現地の写真を撮る", zh: "拍摄实地照片", en: "Take a field photo" },
  replaceFieldPhotoLabel: { ja: "写真を撮り直す", zh: "重拍照片", en: "Retake the photo" },
  wordmark: { ja: "あにみち", zh: "あにみち", en: "あにみち" },
  welcomeTagline: { ja: "あの画面に、行こう。", zh: "あの画面に、行こう。", en: "あの画面に、行こう。" },
  toriiAlt: { ja: "千本鳥居の参道", zh: "千本鸟居的参道", en: "The thousand torii gate path" },
  syncingLabel: { ja: "同期中", zh: "同步中", en: "Syncing" },
  walkProgressUnit: { ja: "巡礼済", zh: "已巡礼", en: "visited" },
} as const satisfies Record<string, Record<WalkLocale, string>>;

export type WalkCopyKey = keyof typeof WALK_COPY;

/** One line of walk copy in one locale. */
export function walkCopy(key: WalkCopyKey, locale: WalkLocale): string {
  return WALK_COPY[key][locale];
}

/** The offline pill text: オフライン · 同期待ち N 件 (or the locale's shape). */
export function offlinePillText(count: number, locale: WalkLocale): string {
  const suffix = walkCopy("offlineQueuedSuffix", locale);
  const parts = [walkCopy("offlineQueuedPrefix", locale), String(count)];
  return suffix === "" ? `${parts.join(" ")}` : `${parts.join(" ")}${suffix}`;
}

/** The walk progress text: 2 / 6 巡礼済 in tabular figures. */
export function walkProgressText(checkedIn: number, total: number, locale: WalkLocale): string {
  return `${String(checkedIn)} / ${String(total)} ${walkCopy("walkProgressUnit", locale)}`;
}

/** The proximity badge text: the bare meter count or the arrival wording. */
export function proximityText(distanceMeters: number | undefined, arrived: boolean, locale: WalkLocale): string {
  if (arrived) return walkCopy("arrivalNearbyLabel", locale);
  if (distanceMeters === undefined) return "";
  return `${String(Math.round(distanceMeters))}${walkCopy("distanceSuffix", locale)}`;
}
