import type { Locale } from "../../i18n/locales";

const COPY = {
  zh: {
    heading: "之前的对话", loading: "正在找回这段会话…", refreshing: "正在更新这段会话…",
    failed: "这段会话暂时没加载出来", failedHint: "重新加载后，可以接着查看之前的内容。",
    refreshFailed: "更新暂时没完成，已显示的内容仍可查看。",
    retry: "重新加载", empty: "这段会话还没有可显示的内容。",
  },
  en: {
    heading: "Previous conversation", loading: "Restoring this conversation…", refreshing: "Updating this conversation…",
    failed: "This conversation couldn’t be loaded", failedHint: "Try loading it again to pick up where you left off.",
    refreshFailed: "The update didn’t finish. You can still view the content shown here.",
    retry: "Load again", empty: "There’s no content to show in this conversation yet.",
  },
  ja: {
    heading: "これまでの会話", loading: "会話を読み込み中…", refreshing: "この会話を更新中…",
    failed: "この会話を読み込めませんでした", failedHint: "再読み込みすると、前の内容から続きを確認できます。",
    refreshFailed: "更新できませんでした。表示中の内容は引き続き確認できます。",
    retry: "再読み込み", empty: "この会話には、まだ表示できる内容がありません。",
  },
} as const;

export function historyReplayCopy(locale: Locale) { return COPY[locale]; }
