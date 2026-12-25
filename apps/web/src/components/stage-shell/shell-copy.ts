/**
 * Colocated trilingual copy for the responsive `StageShell`: the three
 * locked destinations (AI巡礼相談 / マイしおり / 作品・聖地名鑑), the sidebar
 * and rail controls, the mobile drawer and the account / settings trigger.
 * Actionable copy is localized per locale; the wordmark あにみち is a proper
 * noun and never localizes. Lives inside the shell module so no sibling
 * ticket touches shared files.
 */

import { useLocale } from "../../i18n/LocaleProvider";
import type { Locale } from "../../i18n/locales";

export type ShellCopyKey = keyof typeof SHELL_COPY;

export const SHELL_COPY = {
  wordmarkChat: { ja: "あにみち · AI巡礼相談へ", zh: "animichi · 前往 AI 巡礼咨询", en: "animichi · go to the pilgrimage chat" },
  primaryNavLabel: { ja: "メインナビゲーション", zh: "主导航", en: "Primary navigation" },
  sidebarLabel: { ja: "サイドバー", zh: "侧栏", en: "Sidebar" },
  railLabel: { ja: "折りたたみナビゲーション", zh: "收起的导航栏", en: "Collapsed navigation" },
  navChat: { ja: "AI巡礼相談", zh: "AI 巡礼咨询", en: "Pilgrimage chat" },
  navRoutes: { ja: "マイしおり", zh: "我的行程", en: "My routes" },
  routesBack: { ja: "旅のしおり", zh: "旅行行程", en: "Trip itinerary" },
  navWorks: { ja: "作品・聖地名鑑", zh: "作品与圣地图鉴", en: "Works & spots" },
  newChat: { ja: "新しい巡礼を相談", zh: "开始新的巡礼咨询", en: "Start a new pilgrimage chat" },
  newChatShort: { ja: "新規", zh: "新建", en: "New" },
  collapseSidebar: { ja: "サイドバーを折りたたむ", zh: "收起侧栏", en: "Collapse sidebar" },
  expandSidebar: { ja: "サイドバーを広げる", zh: "展开侧栏", en: "Expand sidebar" },
  inProgressLabel: { ja: "進行中のしおり", zh: "进行中的行程", en: "In-progress routes" },
  inProgressEmpty: { ja: "保存したしおりがここに並びます", zh: "保存的行程会显示在这里", en: "Saved routes appear here" },
  stopCount: { ja: "{count} 箇所", zh: "{count} 处", en: "{count} stops" },
  accountGuest: { ja: "ゲスト利用中 · 設定", zh: "游客模式 · 设置", en: "Guest · Settings" },
  accountSignedIn: { ja: "アカウント · 設定", zh: "账号 · 设置", en: "Account · Settings" },
  settingsOpen: { ja: "設定を開く", zh: "打开设置", en: "Open settings" },
  menuOpen: { ja: "メニューを開く", zh: "打开菜单", en: "Open menu" },
  menuClose: { ja: "メニューを閉じる", zh: "关闭菜单", en: "Close menu" },
  menuTitle: { ja: "メニュー", zh: "菜单", en: "Menu" },
  mapRegionLabel: { ja: "聖地の地図", zh: "圣地地图", en: "Pilgrimage map" },
  backToChat: { ja: "会話にもどる", zh: "返回对话", en: "Back to the conversation" },
} as const satisfies Record<string, Record<Locale, string>>;

export function shellCopyRecord(locale: Locale): Record<ShellCopyKey, string> {
  return Object.fromEntries(Object.keys(SHELL_COPY).map((key) => [key, SHELL_COPY[key as ShellCopyKey][locale]])) as Record<ShellCopyKey, string>;
}

/** The shell's copy in the ambient `LocaleProvider` locale. */
export function useShellCopy(): Record<ShellCopyKey, string> {
  return shellCopyRecord(useLocale());
}

/** A saved route's stop count in the locale's own phrasing. */
export function stopCountLabel(template: string, count: number): string {
  return template.replace("{count}", String(count));
}
