/**
 * The localized chrome copy of the Bangumi directory, keyed by the app's
 * locale triple (ja/zh/en). Japanese proper nouns (work titles, place names)
 * are never part of this table: they are data rendered with `lang="ja"`.
 * The copies are explicit per-locale constants — one honest table per locale
 * instead of interpolation machinery — because every count phrase differs per
 * language in ways a shared template cannot express (第N話 / 第N集 / Ep. N).
 */

import type { DirectoryCopy, DirectoryLocale } from "./lib/types";

const JA_COPY: DirectoryCopy = {
  searchPlaceholder: "作品名や地域で探す",
  searchLabel: "作品を検索",
  pointsCountLabel: (count) => `${String(count)} 箇所`,
  regionsCountLabel: (count) => `${String(count)} 地域`,
  regionUnknownLabel: "地域不明",
  emptyCatalogTitle: "まだ作品がありません",
  emptyCatalogHint: "聖地の登録が進むとここに並びます",
  emptyFilterTitle: "見つかりませんでした",
  emptyFilterHint: "別の言葉で試してみてください",
  loadingLabel: "読み込み中",
  errorTitle: "読み込めませんでした",
  errorHint: "電波の届く場所でもう一度",
  retryLabel: "もう一度試す",
  directoryHeading: "聖地一覧",
  episodeLabel: (episode) => `第${String(episode)}話`,
  selectedCountLabel: (count, maximum) => `${String(count)} / ${String(maximum)}`,
  clearSelectionLabel: "選択をクリア",
  startItineraryLabel: "旅程をつくる",
  selectionFullHint: "これ以上は旅程に入りきりません",
  noPointsTitle: "まだ聖地がありません",
  noPointsHint: "この作品の聖地はまだ登録されていません",
  timetableHeading: "旅程の時刻表",
  stopsCountLabel: (count) => `${String(count)} 箇所`,
  transitUnit: "乗り物",
  walkUnit: "徒歩",
  minutesUnit: "分",
  dwellLabel: "滞在",
  totalLabel: "合計",
  openWalkLabel: "歩くモードで開く",
  signInTitle: "このルートを見るにはログイン",
  signInBody: "保存したルートはアカウントに紐づいています",
  signInCta: "ログインする",
};

const ZH_COPY: DirectoryCopy = {
  searchPlaceholder: "按作品名或地区搜索",
  searchLabel: "搜索作品",
  pointsCountLabel: (count) => `${String(count)} 个圣地`,
  regionsCountLabel: (count) => `${String(count)} 个地区`,
  regionUnknownLabel: "地区不明",
  emptyCatalogTitle: "还没有作品",
  emptyCatalogHint: "圣地登记后会出现在这里",
  emptyFilterTitle: "没有找到",
  emptyFilterHint: "换个关键词试试",
  loadingLabel: "加载中",
  errorTitle: "无法加载",
  errorHint: "请到信号好的地方重试",
  retryLabel: "重试",
  directoryHeading: "圣地一览",
  episodeLabel: (episode) => `第${String(episode)}集`,
  selectedCountLabel: (count, maximum) => `${String(count)} / ${String(maximum)}`,
  clearSelectionLabel: "清除选择",
  startItineraryLabel: "制作行程",
  selectionFullHint: "已达行程上限",
  noPointsTitle: "还没有圣地",
  noPointsHint: "这部作品的圣地尚未登记",
  timetableHeading: "行程时间表",
  stopsCountLabel: (count) => `${String(count)} 站`,
  transitUnit: "乘车",
  walkUnit: "步行",
  minutesUnit: "分钟",
  dwellLabel: "停留",
  totalLabel: "合计",
  openWalkLabel: "打开步行模式",
  signInTitle: "登录后查看这条路线",
  signInBody: "保存的路线与账号绑定",
  signInCta: "登录",
};

const EN_COPY: DirectoryCopy = {
  searchPlaceholder: "Search by title or region",
  searchLabel: "Search works",
  pointsCountLabel: (count) => `${String(count)} points`,
  regionsCountLabel: (count) => count === 1 ? "1 region" : `${String(count)} regions`,
  regionUnknownLabel: "Region unknown",
  emptyCatalogTitle: "No works yet",
  emptyCatalogHint: "Works appear here as points are published",
  emptyFilterTitle: "Nothing found",
  emptyFilterHint: "Try a different search term",
  loadingLabel: "Loading",
  errorTitle: "Could not load",
  errorHint: "Try again where the signal reaches",
  retryLabel: "Try again",
  directoryHeading: "Point directory",
  episodeLabel: (episode) => `Ep. ${String(episode)}`,
  selectedCountLabel: (count, maximum) => `${String(count)} / ${String(maximum)}`,
  clearSelectionLabel: "Clear selection",
  startItineraryLabel: "Plan the itinerary",
  selectionFullHint: "The itinerary is full",
  noPointsTitle: "No pilgrimage points yet",
  noPointsHint: "No points are published for this work yet",
  timetableHeading: "Route timetable",
  stopsCountLabel: (count) => `${String(count)} stops`,
  transitUnit: "transit",
  walkUnit: "walk",
  minutesUnit: "min",
  dwellLabel: "stay",
  totalLabel: "Total",
  openWalkLabel: "Open walk mode",
  signInTitle: "Sign in to see this route",
  signInBody: "Saved routes belong to your account",
  signInCta: "Sign in",
};

const COPIES: Readonly<Record<DirectoryLocale, DirectoryCopy>> = { ja: JA_COPY, zh: ZH_COPY, en: EN_COPY };

/** The full localized chrome for one locale. */
export function directoryCopyFor(locale: DirectoryLocale): DirectoryCopy {
  return COPIES[locale];
}

/** One minute figure with its localized unit, tabular-figure safe. */
export function minutesText(minutes: number, unit: string): string {
  return `${String(minutes)} ${unit}`;
}
