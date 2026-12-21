/**
 * Locale-aware sample copy for the deferred-auth workshop stories, colocated
 * with the feature so the shared `.storybook/storybook-copy.tsx` stays
 * untouched (parallel-ticket zero-overlap contract).
 */

import type { StoryLocale } from "../../../.storybook/storybook-copy";
import type { DeferredAuthLabels } from "./lib/labels";

export const DEFERRED_AUTH_COPY = {
  drawerTitle: { ja: "旅程を保存する", zh: "保存行程", en: "Save your itinerary" },
  saveHint: { ja: "ログインすると、この旅程をどの端末からでも開けます。", zh: "登录后可以在任何设备上打开这份行程。", en: "Sign in to open this itinerary on any device." },
  emailLabel: { ja: "メールアドレス", zh: "邮箱地址", en: "Email address" },
  emailRequiredError: { ja: "メールアドレスを入力してください", zh: "请输入邮箱地址", en: "Please enter your email address" },
  emailInvalidError: { ja: "メールアドレスの形式が正しくありません", zh: "邮箱地址格式不正确", en: "That email address does not look right" },
  submitLabel: { ja: "マジックリンクを送る", zh: "发送魔法链接", en: "Send the magic link" },
  sendingLabel: { ja: "送信中…", zh: "发送中…", en: "Sending…" },
  sentHeading: { ja: "メールを送りました", zh: "邮件已发送", en: "Check your inbox" },
  sentBody: { ja: "届いたリンクを開くとログインが完了します。", zh: "打开邮件里的链接即可完成登录。", en: "Open the link in the email to finish signing in." },
  resendLabel: { ja: "もう一度送る", zh: "重新发送", en: "Send it again" },
  changeEmailLabel: { ja: "メールアドレスを変更", zh: "更换邮箱地址", en: "Use a different email" },
  closeLabel: { ja: "閉じる", zh: "关闭", en: "Close" },
  checkingAuthLabel: { ja: "ログイン状態を確認しています", zh: "正在确认登录状态", en: "Checking your sign-in status" },
  claimBody: { ja: "ゲストの下書きをアカウントに引き継ぎます。", zh: "将访客草稿迁移到你的账号。", en: "Moving your guest draft into your account." },
  claimingLabel: { ja: "下書きを引き継いでいます", zh: "正在迁移草稿", en: "Claiming your draft" },
  claimedHeading: { ja: "引き継ぎが完了しました", zh: "迁移完成", en: "Your draft is saved" },
  claimedBody: { ja: "この端末の下書きはアカウントに保存されました。", zh: "这台设备上的草稿已保存到账号。", en: "The draft on this device now lives in your account." },
  claimErrorTitle: { ja: "引き継げませんでした", zh: "无法迁移草稿", en: "Could not claim the draft" },
  claimErrorHint: { ja: "電波の届く場所でもう一度お試しください。", zh: "请到信号好的地方重试。", en: "Try again where the signal reaches." },
  sendErrorTitle: { ja: "メールを送れませんでした", zh: "无法发送邮件", en: "Could not send the email" },
  sendErrorHint: { ja: "時間をおいてもう一度お試しください。", zh: "请稍后再试。", en: "Wait a moment and try again." },
  retryLabel: { ja: "もう一度試す", zh: "重试", en: "Try again" },
  routeTitle: { ja: "宇治と平等院の一日", zh: "宇治与平等院一日游", en: "A day in Uji and Byodo-in" },
} as const satisfies Record<string, Record<StoryLocale, string>>;

export type DeferredAuthCopyKey = keyof typeof DEFERRED_AUTH_COPY;

export function deferredCopy(key: DeferredAuthCopyKey, locale: StoryLocale): string {
  return DEFERRED_AUTH_COPY[key][locale];
}

function storyFieldCopy(locale: StoryLocale) {
  return {
    emailLabel: deferredCopy("emailLabel", locale),
    emailPlaceholder: "you@example.com",
    emailRequiredError: deferredCopy("emailRequiredError", locale),
    emailInvalidError: deferredCopy("emailInvalidError", locale),
    submitLabel: deferredCopy("submitLabel", locale),
    sendingLabel: deferredCopy("sendingLabel", locale),
  };
}

function storyFormCopy(locale: StoryLocale) {
  return {
    drawerTitle: deferredCopy("drawerTitle", locale),
    saveHint: deferredCopy("saveHint", locale),
    ...storyFieldCopy(locale),
  };
}

function storySendCopy(locale: StoryLocale) {
  return { ...storyFormCopy(locale), sendErrorTitle: deferredCopy("sendErrorTitle", locale), sendErrorHint: deferredCopy("sendErrorHint", locale) };
}

function storySentCopy(locale: StoryLocale) {
  return {
    sentHeading: deferredCopy("sentHeading", locale),
    sentBody: deferredCopy("sentBody", locale),
    resendLabel: deferredCopy("resendLabel", locale),
    changeEmailLabel: deferredCopy("changeEmailLabel", locale),
    closeLabel: deferredCopy("closeLabel", locale),
    ...storyProbeCopy(locale),
  };
}

function storyProbeCopy(locale: StoryLocale) {
  return { checkingAuthLabel: deferredCopy("checkingAuthLabel", locale), retryLabel: deferredCopy("retryLabel", locale) };
}

function storyClaimCopy(locale: StoryLocale) {
  return {
    claimBody: deferredCopy("claimBody", locale),
    claimingLabel: deferredCopy("claimingLabel", locale),
    claimedHeading: deferredCopy("claimedHeading", locale),
    claimedBody: deferredCopy("claimedBody", locale),
    claimErrorTitle: deferredCopy("claimErrorTitle", locale),
    claimErrorHint: deferredCopy("claimErrorHint", locale),
  };
}

/** Localized `DeferredAuthLabels` for a story locale. */
export function deferredAuthStoryLabels(locale: StoryLocale): DeferredAuthLabels {
  return { ...storySendCopy(locale), ...storySentCopy(locale), ...storyClaimCopy(locale) };
}
