/**
 * Colocated trilingual copy for the account surfaces (FE-T3C): the in-place
 * `SettingsDialog` and the `SavedRoute` library. Two disciplines, mirroring
 * `.storybook/storybook-copy.tsx`: actionable copy is localized per locale;
 * Japanese proper nouns (place names, anime titles) stay Japanese and are
 * marked `lang="ja"` at render. This file lives inside the feature so no
 * sibling ticket touches the shared `.storybook/` workshop files.
 */

import { useLocale } from "../../i18n/LocaleProvider";
import type { Locale } from "../../i18n/locales";

export type AccountCopyKey = keyof typeof ACCOUNT_COPY;

export const ACCOUNT_COPY = {
  settingsTitle: { ja: "設定", zh: "设置", en: "Settings" },
  settingsDescription: { ja: "キー・テーマ・アカウントをここで整えます。", zh: "在这里管理密钥、主题和账号。", en: "Keys, theme and account, right where you are." },
  closeDialog: { ja: "閉じる", zh: "关闭", en: "Close" },
  appearanceSection: { ja: "テーマ", zh: "主题", en: "Theme" },
  appearanceSystem: { ja: "自動", zh: "自动", en: "Auto" },
  appearanceLight: { ja: "昼", zh: "白天", en: "Day" },
  appearanceDark: { ja: "夜", zh: "夜间", en: "Night" },
  appearanceGroupLabel: { ja: "表示モード", zh: "显示模式", en: "Appearance" },
  paletteGroupLabel: { ja: "テーマカラー", zh: "主题色", en: "Palette" },
  paletteTorii: { ja: "稲荷朱紅", zh: "稻荷朱红", en: "Torii vermilion" },
  paletteSora: { ja: "晴空瑠璃", zh: "晴空琉璃", en: "Clear-sky lapis" },
  paletteShinryoku: { ja: "新緑", zh: "新绿", en: "Fresh green" },
  languageSection: { ja: "ことば", zh: "语言", en: "Language" },
  languageGroupLabel: { ja: "表示言語", zh: "界面语言", en: "Interface language" },
  byokSection: { ja: "APIキー (BYOK)", zh: "API 密钥 (BYOK)", en: "API key (BYOK)" },
  byokEditLabel: { ja: "設定", zh: "编辑", en: "Configure" },
  byokCollapseLabel: { ja: "閉じる", zh: "收起", en: "Hide" },
  byokProviderLabel: { ja: "プロバイダー", zh: "服务商", en: "Provider" },
  providerOpenaiCompatible: { ja: "OpenAI互換", zh: "OpenAI 兼容", en: "OpenAI-compatible" },
  providerAnthropic: { ja: "Anthropic", zh: "Anthropic", en: "Anthropic" },
  providerGemini: { ja: "Gemini", zh: "Gemini", en: "Gemini" },
  apiKeyLabel: { ja: "APIキー", zh: "API 密钥", en: "API key" },
  apiKeyPlaceholder: { ja: "キーを貼り付け", zh: "粘贴密钥", en: "Paste the key" },
  showKeyLabel: { ja: "表示", zh: "显示", en: "Show" },
  hideKeyLabel: { ja: "隠す", zh: "隐藏", en: "Hide" },
  modelLabel: { ja: "モデル", zh: "模型", en: "Model" },
  baseUrlLabel: { ja: "ベースURL", zh: "Base URL", en: "Base URL" },
  baseUrlHelp: { ja: "ASCII のホストだけ使えます。", zh: "仅支持 ASCII 主机名。", en: "ASCII hosts only." },
  saveKeyLabel: { ja: "保存して試す", zh: "保存并测试", en: "Save and test" },
  clearKeyLabel: { ja: "削除", zh: "删除", en: "Clear" },
  testingLabel: { ja: "接続を確認中…", zh: "正在测试连接…", en: "Testing the connection…" },
  keySavedHint: { ja: "キーはこの端末のセッションにだけ残ります。", zh: "密钥仅保存在本设备的会话中。", en: "The key stays in this device's session only." },
  keySavedValid: { ja: "キーは有効です。", zh: "密钥有效。", en: "The key is valid." },
  keyStoredUntested: { ja: "キーが保存されています。", zh: "已保存密钥。", en: "A key is saved." },
  visionCapable: { ja: "画像認識に対応しています。", zh: "支持图像识别。", en: "Vision recognition is supported." },
  noKeyYet: { ja: "まだキーはありません。", zh: "还没有密钥。", en: "No key yet." },
  errorKeyRequired: { ja: "キーを入力してください。", zh: "请输入密钥。", en: "Please enter the key." },
  errorKeyInvalid: { ja: "キーに使えない文字が含まれています。", zh: "密钥包含无效字符。", en: "The key contains invalid characters." },
  errorModelRequired: { ja: "モデル名を入力してください。", zh: "请输入模型名称。", en: "Please enter the model name." },
  errorBaseUrlInvalid: { ja: "ベースURLに使えない文字が含まれています。", zh: "Base URL 包含无效字符。", en: "The base URL contains invalid characters." },
  errorCredentialRejected: { ja: "このキーは受け付けられませんでした。", zh: "该密钥未被接受。", en: "The key was not accepted." },
  errorUnreachable: { ja: "プロバイダーに届きませんでした。", zh: "无法连接服务商。", en: "The provider could not be reached." },
  errorRequiresLogin: { ja: "BYOKの設定にはログインが必要です。", zh: "设置 BYOK 需要登录。", en: "BYOK requires signing in." },
  byokSignInHint: { ja: "キーの保存にはログインが必要です。", zh: "保存密钥需要登录。", en: "Sign in to save a key." },
  errorProbeFailed: { ja: "確認できませんでした。時間をおいてもう一度。", zh: "无法验证，请稍后再试。", en: "Could not verify; try again in a little while." },
  accountSection: { ja: "アカウント", zh: "账号", en: "Account" },
  signedInAs: { ja: "ログイン中", zh: "已登录", en: "Signed in" },
  signOutLabel: { ja: "ログアウト", zh: "退出登录", en: "Sign out" },
  signInLabel: { ja: "ログイン", zh: "登录", en: "Sign in" },
  guestHint: { ja: "ログインすると端末をまたいで開けます。", zh: "登录后可跨设备打开。", en: "Sign in to open your routes across devices." },
  checkingAuth: { ja: "確認中…", zh: "确认中…", en: "Checking…" },
  routesTitle: { ja: "マイしおり", zh: "我的行程", en: "My routes" },
  openTimetable: { ja: "しおりを開く", zh: "打开行程", en: "Open the itinerary" },
  openFieldMode: { ja: "現地モード", zh: "实地模式", en: "Field mode" },
  resumeDraft: { ja: "下書きをつづける", zh: "继续草稿", en: "Resume the draft" },
  stopsUnit: { ja: "駅", zh: "站", en: "stops" },
  transitLabel: { ja: "乗り物", zh: "乘车", en: "transit" },
  walkLabel: { ja: "徒歩", zh: "步行", en: "walk" },
  minutesUnit: { ja: "分", zh: "分钟", en: "min" },
  updatedPrefix: { ja: "更新", zh: "更新于", en: "Updated" },
  libraryEmptyTitle: { ja: "まだ保存したルートがありません", zh: "还没有保存的路线", en: "No saved routes yet" },
  libraryEmptyHint: { ja: "旅程を保存するとここに並びます。", zh: "保存行程后会列在这里。", en: "Save an itinerary and it appears here." },
  libraryLoading: { ja: "ルートを読み込み中", zh: "正在加载路线", en: "Loading your routes" },
  libraryErrorTitle: { ja: "ルートを読み込めませんでした", zh: "无法加载路线", en: "The routes could not load" },
  libraryErrorHint: { ja: "電波の届く場所でもう一度試してください。", zh: "请到信号好的地方再试一次。", en: "Try again where the signal reaches." },
  retryLabel: { ja: "もう一度試す", zh: "重试", en: "Try again" },
  signedOutTitle: { ja: "ログインするとルートが開けます", zh: "登录后即可查看路线", en: "Sign in to open your routes" },
  signedOutHint: { ja: "保存したルートはアカウントに紐づいています。", zh: "保存的路线与账号绑定。", en: "Saved routes belong to your account." },
  beginPilgrimage: { ja: "巡礼をはじめる", zh: "开始巡礼", en: "Start a pilgrimage" },
  legalNavLabel: { ja: "法務ページ", zh: "法律页面", en: "Legal pages" },
  termsLabel: { ja: "利用規約", zh: "服务条款", en: "Terms of service" },
  privacyLabel: { ja: "プライバシーポリシー", zh: "隐私协议", en: "Privacy policy" },
  signOutFailed: { ja: "ログアウトできませんでした。時間をおいてもう一度。", zh: "退出登录失败，请稍后再试。", en: "Sign-out did not complete. Try again in a little while." },
  stageDraft: { ja: "下書き", zh: "草稿", en: "Draft" },
  stageSaved: { ja: "保存済", zh: "已保存", en: "Saved" },
  stageCompleted: { ja: "巡礼済", zh: "已巡礼", en: "Completed" },
  newRouteCta: { ja: "＋ 新規相談", zh: "＋ 新建咨询", en: "New route" },
  routeListLabel: { ja: "保存したしおり一覧", zh: "已保存行程列表", en: "Saved routes list" },
} as const satisfies Record<string, Record<Locale, string>>;

export function accountCopy(key: AccountCopyKey, locale: Locale): string {
  return ACCOUNT_COPY[key][locale];
}

/** The full localized record in one lookup, for hosts passing `copy` down
 * to the pure-props surfaces (`useLocale()` must run inside a
 * `LocaleProvider`; Storybook stories resolve their toolbar locale instead). */
export function useAccountCopy(): Record<AccountCopyKey, string> {
  return copyRecord(useLocale());
}

export function copyRecord(locale: Locale): Record<AccountCopyKey, string> {
  return Object.fromEntries(Object.keys(ACCOUNT_COPY).map((key) => [key, accountCopy(key as AccountCopyKey, locale)])) as Record<AccountCopyKey, string>;
}
