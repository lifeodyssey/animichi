/**
 * Colocated trilingual copy for the responsive `StageShell` (FE-T3C):
 * navigation labels and the settings trigger. Actionable copy is localized
 * per locale; the wordmark あにみち is a proper noun and never localizes.
 * Lives inside the shell module so no sibling ticket touches shared files.
 */

import { useLocale } from "../../i18n/LocaleProvider";
import type { Locale } from "../../i18n/locales";

export type ShellCopyKey = keyof typeof SHELL_COPY;

export const SHELL_COPY = {
  wordmarkHome: { ja: "あにみち ホームへ", zh: "回到 animichi 首页", en: "Back to the animichi doorway" },
  primaryNavLabel: { ja: "メインナビゲーション", zh: "主导航", en: "Primary navigation" },
  navWorkbench: { ja: "作業台", zh: "工作台", en: "Workbench" },
  navBangumi: { ja: "作品", zh: "作品", en: "Bangumi" },
  navRoutes: { ja: "ルート", zh: "路线", en: "Routes" },
  settingsOpen: { ja: "設定を開く", zh: "打开设置", en: "Open settings" },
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
