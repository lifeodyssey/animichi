/**
 * Locale-aware sample copy for the Washi workshop stories. Stories render
 * under `<html lang>` following the toolbar locale, so hardcoded Japanese
 * labels would be read out in the wrong language. Two disciplines:
 * actionable copy (labels, hints, actions) is LOCALIZED per locale; Japanese
 * proper nouns (place names, anime titles) stay Japanese but are marked
 * `lang="ja"` through the `<Ja>` helper so a screen reader never reads them
 * with an en/zh language declaration.
 */

import type { ReactNode } from "react";

export type StoryLocale = "ja" | "zh" | "en";

export function storyLocaleOf(globals: unknown): StoryLocale {
  const locale = typeof globals === "object" && globals !== null ? (globals as Record<string, unknown>).locale : undefined;
  return locale === "zh" || locale === "en" ? locale : "ja";
}

/* Wraps a fixed Japanese proper noun: `lang="ja"` is only needed when the
 * document itself is not already Japanese. */
export function Ja({ children }: Readonly<{ children: ReactNode }>) {
  return <span lang="ja">{children}</span>;
}

export const GALLERY_COPY = {
  beginPilgrimage: { ja: "巡礼をはじめる", zh: "开始巡礼", en: "Start the pilgrimage" },
  openDraft: { ja: "下書きを開く", zh: "打开草稿", en: "Open the draft" },
  later: { ja: "あとで", zh: "稍后", en: "Later" },
  delete: { ja: "削除", zh: "删除", en: "Delete" },
  close: { ja: "閉じる", zh: "关闭", en: "Close" },
  departure: { ja: "出発地", zh: "出发地", en: "Departure" },
  departurePlaceholder: { ja: "例: 宇治駅", zh: "例：宇治站", en: "e.g. Uji Station" },
  departureRequired: { ja: "出発地を入力してください", zh: "请输入出发地", en: "Please enter a departure point" },
  searching: { ja: "検索中…", zh: "搜索中…", en: "Searching…" },
  saving: { ja: "保存中", zh: "保存中", en: "Saving" },
  loading: { ja: "読み込み中", zh: "加载中", en: "Loading" },
  loadFailed: { ja: "読み込めませんでした", zh: "无法加载", en: "Could not load" },
  retryHint: { ja: "電波の届く場所でもう一度", zh: "请到信号好的地方重试", en: "Try again where the signal reaches" },
  noPointsYet: { ja: "まだ聖地がありません", zh: "还没有圣地", en: "No pilgrimage points yet" },
  addFirstPoint: { ja: "地図から最初の一箇所を加えましょう", zh: "从地图上加入第一个地点吧", en: "Add the first point from the map" },
  undoMessage: { ja: "「宇治橋」を旅程から外しました", zh: "已将「宇治桥」从行程中移除", en: "Removed “Uji Bridge” from the itinerary" },
  ujiStation: { ja: "宇治駅", zh: "宇治站", en: "Uji Station" },
  dismissLabel: { ja: "取り除く", zh: "移除", en: "Remove" },
  saveRoute: { ja: "ルートを保存", zh: "保存路线", en: "Save the route" },
  openSaveDialog: { ja: "保存ダイアログを開く", zh: "打开保存对话框", en: "Open the save dialog" },
  saveAction: { ja: "保存する", zh: "保存", en: "Save" },
  settingsTitle: { ja: "設定", zh: "设置", en: "Settings" },
  settingsBody: { ja: "アカウントとキーの設定をここで開きます。", zh: "在这里打开账号和密钥设置。", en: "Account and key settings open here in place." },
  crossDeviceHint: { ja: "ログインすると端末をまたいで開けます", zh: "登录后可跨设备打开", en: "Sign in to open it across devices" },
  guestDraftHint: { ja: "ゲストの下書きはこの端末に残ります。", zh: "访客草稿保存在这台设备上。", en: "The guest draft stays on this device." },
  undoLabel: { ja: "元に戻す", zh: "撤销", en: "Undo" },
  retryLabel: { ja: "もう一度試す", zh: "重试", en: "Try again" },
  memoLabel: { ja: "旅のメモ", zh: "旅行笔记", en: "Trip notes" },
  memoPlaceholder: { ja: "寄り道したい場所は？", zh: "想顺路去哪里？", en: "Anywhere you want to stop by?" },
  memoTooLong: { ja: "200文字以内で書いてください", zh: "请写在200字以内", en: "Please keep it under 200 characters" },
  disabled: { ja: "disabled", zh: "disabled", en: "disabled" },
} as const satisfies Record<string, Record<StoryLocale, string>>;

export type GalleryCopyKey = keyof typeof GALLERY_COPY;

export function copy(key: GalleryCopyKey, locale: StoryLocale): string {
  return GALLERY_COPY[key][locale];
}
