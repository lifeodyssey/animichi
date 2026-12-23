/**
 * Colocated trilingual copy for the pilgrimage-stage surfaces and their
 * stories (ja/zh/en). Two disciplines, mirroring `.storybook/storybook-copy`:
 * actionable copy is localized per locale; Japanese proper nouns (place
 * names, anime titles) stay Japanese and are marked `lang="ja"` at render.
 * This file lives inside the feature so FE-T2B never touches the shared
 * `.storybook/storybook-copy.tsx` (zero overlap with FE-T2C).
 */

export type StageLocale = "ja" | "zh" | "en";

/** Reads the Storybook toolbar locale globals into a stage locale. */
export function stageLocaleOf(globals: unknown): StageLocale {
  const locale = typeof globals === "object" && globals !== null ? (globals as Record<string, unknown>).locale : undefined;
  return locale === "zh" || locale === "en" ? locale : "ja";
}

export const STAGE_COPY = {
  mapLabel: { ja: "聖地の地図", zh: "圣地地图", en: "Pilgrimage map" },
  pointListLabel: { ja: "聖地リスト", zh: "圣地列表", en: "Point list" },
  loadingMap: { ja: "地図を読み込み中", zh: "地图加载中", en: "Loading the map" },
  loadFailed: { ja: "読み込めませんでした", zh: "无法加载", en: "Could not load" },
  loadFailedHint: { ja: "電波の届く場所でもう一度試してください", zh: "请到信号好的地方再试一次", en: "Try again where the signal reaches" },
  retryLabel: { ja: "もう一度試す", zh: "重试", en: "Try again" },
  emptyTitle: { ja: "まだ聖地がありません", zh: "还没有圣地", en: "No pilgrimage points yet" },
  emptyHint: { ja: "作品をえらぶと聖地がここに並びます", zh: "选择作品后圣地会列在这里", en: "Pick a work and its points appear here" },
  draftListLabel: { ja: "旅程の下書き", zh: "行程草稿", en: "Itinerary draft" },
  loadingList: { ja: "旅程を組み立て中", zh: "正在编排行程", en: "Building the itinerary" },
  errorTitle: { ja: "旅程を組み立てられませんでした", zh: "无法编排行程", en: "The itinerary could not be built" },
  errorHint: { ja: "時間をおいてもう一度試してください", zh: "请稍后再试一次", en: "Please try again in a little while" },
  dismissLabel: { ja: "閉じる", zh: "关闭", en: "Dismiss" },
  transitLabel: { ja: "乗り物", zh: "乘车", en: "transit" },
  walkLabel: { ja: "徒歩", zh: "步行", en: "walk" },
  minutesUnit: { ja: "分", zh: "分钟", en: "min" },
  stopLabel: { ja: "停", zh: "站", en: "stop" },
  colocatedLabel: { ja: "同じ場所", zh: "同一地点", en: "same place" },
  pointsUnit: { ja: "箇所", zh: "处", en: "points" },
  swapAction: { ja: "入れ替える", zh: "替换", en: "Swap in" },
  swapShortAction: { ja: "入替", zh: "替换", en: "Swap" },
  pinnedLabel: { ja: "必去", zh: "必去", en: "Must" },
  swapListLabel: { ja: "入れ替え候補", zh: "替换候选", en: "Swap candidates" },
  saveRouteLabel: { ja: "旅程を保存する", zh: "保存行程", en: "Save the itinerary" },
  saveRouteTitle: { ja: "宇治の巡礼", zh: "宇治巡礼", en: "Uji pilgrimage" },
  undoMessage: { ja: "直前の変更を取り消せます", zh: "可以撤销刚才的修改", en: "The last change can be undone" },
  undoLabel: { ja: "元に戻す", zh: "撤销", en: "Undo" },
  postcardLabel: { ja: "くらべるポストカード", zh: "对比明信片", en: "Compare postcard" },
  compareSliderLabel: { ja: "アニメと現地の比較スライダー", zh: "动画与实景对比滑块", en: "Anime versus field comparison slider" },
  animeFrameAlt: { ja: "アニメのワンシーン", zh: "动画场景画面", en: "The anime reference frame" },
  fieldPhotoAlt: { ja: "現地で撮った写真", zh: "实地拍摄的照片", en: "The field photograph" },
  animePlaceholder: { ja: "アニメのコマはまだありません", zh: "还没有动画画面", en: "No anime frame yet" },
  fieldPlaceholder: { ja: "まだ現地写真がありません", zh: "还没有实地照片", en: "No field photo yet" },
  checkInLabel: { ja: "巡礼済にする", zh: "标记为已巡礼", en: "Mark as visited" },
  checkedInLabel: { ja: "巡礼済", zh: "已巡礼", en: "Visited" },
  offlineQueuedLabel: { ja: "オフライン送信待ち", zh: "等待离线同步", en: "Queued offline" },
  shareLabel: { ja: "9:16でシェア", zh: "以9:16分享", en: "Share as 9:16" },
  sharingLabel: { ja: "シェア準備中", zh: "分享准备中", en: "Preparing the share" },
  compareEmptyTitle: { ja: "くらべる写真がありません", zh: "没有可对比的照片", en: "Nothing to compare yet" },
  loadingPostcard: { ja: "写真を読み込み中", zh: "照片加载中", en: "Loading the photos" },
  loadPhotosFailed: { ja: "写真を読み込めませんでした", zh: "无法加载照片", en: "The photos could not load" },
  animeTag: { ja: "アニメ", zh: "动画", en: "Anime" },
  fieldTag: { ja: "現地", zh: "实景", en: "Field" },
  compareEmptyHint: { ja: "聖地に着いたら写真を撮りましょう", zh: "到了圣地就拍张照片吧", en: "Take a photo when you reach the point" },
} as const satisfies Record<string, Record<StageLocale, string>>;

export type StageCopyKey = keyof typeof STAGE_COPY;

/** One line of stage copy in one locale. */
export function stageCopy(key: StageCopyKey, locale: StageLocale): string {
  return STAGE_COPY[key][locale];
}

/**
 * The full default label sets for the three surfaces in one locale. Stories
 * pass these as the `labels` prop; production hosts may override any key.
 */
import type { PointMapCanvasLabels } from "./PointMapCanvas";
import type { ItineraryDraftListLabels } from "./ItineraryDraftList";
import type { PointPostcardCompareLabels } from "./PointPostcardCompare";

export function mapCanvasLabels(locale: StageLocale): PointMapCanvasLabels {
  return { mapLabel: stageCopy("mapLabel", locale), listLabel: stageCopy("pointListLabel", locale), loadingLabel: stageCopy("loadingMap", locale),
    errorTitle: stageCopy("loadFailed", locale), errorHint: stageCopy("loadFailedHint", locale), retryLabel: stageCopy("retryLabel", locale),
    emptyTitle: stageCopy("emptyTitle", locale), emptyHint: stageCopy("emptyHint", locale) };
}

export function draftListLabels(locale: StageLocale): ItineraryDraftListLabels {
  const state = { draftListLabel: stageCopy("draftListLabel", locale), loadingTitle: stageCopy("loadingList", locale), errorTitle: stageCopy("errorTitle", locale),
    errorHint: stageCopy("errorHint", locale), dismissLabel: stageCopy("dismissLabel", locale), emptyTitle: stageCopy("emptyTitle", locale), emptyHint: stageCopy("emptyHint", locale) };
  const units = { transitLabel: stageCopy("transitLabel", locale), walkLabel: stageCopy("walkLabel", locale), minutesUnit: stageCopy("minutesUnit", locale),
    stopLabel: stageCopy("stopLabel", locale), colocatedLabel: stageCopy("colocatedLabel", locale), pointsUnit: stageCopy("pointsUnit", locale) };
  const actions = { swapAction: stageCopy("swapAction", locale), swapShortAction: stageCopy("swapShortAction", locale), pinnedLabel: stageCopy("pinnedLabel", locale),
    swapListLabel: stageCopy("swapListLabel", locale), saveLabel: stageCopy("saveRouteLabel", locale),
    saveTitle: stageCopy("saveRouteTitle", locale), undoMessage: stageCopy("undoMessage", locale), undoLabel: stageCopy("undoLabel", locale) };
  return { ...state, ...units, ...actions };
}

export function compareLabels(locale: StageLocale): PointPostcardCompareLabels {
  const frame = { postcardLabel: stageCopy("postcardLabel", locale), sliderLabel: stageCopy("compareSliderLabel", locale), animeTag: stageCopy("animeTag", locale), fieldTag: stageCopy("fieldTag", locale), animeFrameAlt: stageCopy("animeFrameAlt", locale), fieldPhotoAlt: stageCopy("fieldPhotoAlt", locale),
    animePlaceholder: stageCopy("animePlaceholder", locale), fieldPlaceholder: stageCopy("fieldPlaceholder", locale) };
  const actions = { checkInLabel: stageCopy("checkInLabel", locale), checkedInLabel: stageCopy("checkedInLabel", locale), offlineQueuedLabel: stageCopy("offlineQueuedLabel", locale),
    shareLabel: stageCopy("shareLabel", locale), sharingLabel: stageCopy("sharingLabel", locale) };
  const states = { loadingLabel: stageCopy("loadingPostcard", locale), errorTitle: stageCopy("loadPhotosFailed", locale), errorHint: stageCopy("loadFailedHint", locale),
    retryLabel: stageCopy("retryLabel", locale), emptyTitle: stageCopy("compareEmptyTitle", locale), emptyHint: stageCopy("compareEmptyHint", locale) };
  return { ...frame, ...actions, ...states };
}
