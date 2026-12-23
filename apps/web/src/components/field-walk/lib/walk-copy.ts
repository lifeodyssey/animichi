/**
 * Colocated trilingual copy of the field-walk composition (ja/zh/en) — the
 * walk bar, pills, switcher and capture labels. The Senbon Torii welcome
 * copy lives in `welcome-copy.ts` so the splash never carries this table.
 * Actionable copy is localized per locale; Japanese proper nouns stay
 * Japanese and carry `lang="ja"` at render. Lives inside the module so
 * FE-T3B never edits a shared copy file a sibling Wave-3 ticket owns.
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
  syncingLabel: { ja: "同期中", zh: "同步中", en: "Syncing" },
  walkProgressUnit: { ja: "巡礼済", zh: "已巡礼", en: "visited" },
  backLabel: { ja: "しおり", zh: "行程", en: "Itinerary" },
  backAriaLabel: { ja: "旅のしおりへ戻る", zh: "返回行程", en: "Back to the itinerary" },
  arriveLabel: { ja: "ここに来た", zh: "到这里了", en: "I am here" },
  arrivedLabel: { ja: "ここに来た（記録済）", zh: "已到达（已记录）", en: "Arrived (recorded)" },
  offlineReadyHint: { ja: "圏外でも即時落印OK", zh: "无网络也能立即盖章", en: "Stamp offline instantly" },
  shootingGuide: { ja: "画面の構図に合わせて、現地の画角を重ねて撮影しましょう。", zh: "对照画面构图，叠合现场视角拍摄。", en: "Match the frame composition and capture the field angle." },
  heroAnimeTag: { ja: "アニメ原作", zh: "动画原作", en: "Anime frame" },
  heroFieldTag: { ja: "現地カメラ", zh: "实地相机", en: "Field camera" },
  episodePrefix: { ja: "第{ep}話", zh: "第{ep}集", en: "Ep. {ep}" },
  shareShortLabel: { ja: "9:16", zh: "9:16", en: "9:16" },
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
  return suffix === "" ? parts.join(" ") : `${parts.join(" ")}${suffix}`;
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
