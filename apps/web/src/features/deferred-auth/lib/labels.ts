/**
 * Localized chrome copy for the `DeferredAuthDrawer` — every user-facing
 * string is overridable so Storybook, Vitest, and the browser render the
 * drawer in any locale without transport wiring. Japanese is the authored
 * default, matching the product's primary audience.
 */

export type DeferredAuthLabels = Readonly<{
  drawerTitle: string;
  saveHint: string;
  emailLabel: string;
  emailPlaceholder: string;
  emailRequiredError: string;
  emailInvalidError: string;
  submitLabel: string;
  sendingLabel: string;
  sentHeading: string;
  sentBody: string;
  resendLabel: string;
  changeEmailLabel: string;
  closeLabel: string;
  checkingAuthLabel: string;
  claimBody: string;
  claimingLabel: string;
  claimedHeading: string;
  claimedBody: string;
  claimErrorTitle: string;
  claimErrorHint: string;
  sendErrorTitle: string;
  sendErrorHint: string;
  retryLabel: string;
}>;

export const DEFAULT_DEFERRED_AUTH_LABELS: DeferredAuthLabels = {
  drawerTitle: "旅程を保存する",
  saveHint: "ログインすると、この旅程をどの端末からでも開けます。",
  emailLabel: "メールアドレス",
  emailPlaceholder: "you@example.com",
  emailRequiredError: "メールアドレスを入力してください",
  emailInvalidError: "メールアドレスの形式が正しくありません",
  submitLabel: "マジックリンクを送る",
  sendingLabel: "送信中…",
  sentHeading: "メールを送りました",
  sentBody: "届いたリンクを開くとログインが完了します。",
  resendLabel: "もう一度送る",
  changeEmailLabel: "メールアドレスを変更",
  closeLabel: "閉じる",
  checkingAuthLabel: "ログイン状態を確認しています",
  claimBody: "ゲストの下書きをアカウントに引き継ぎます。",
  claimingLabel: "下書きを引き継いでいます",
  claimedHeading: "引き継ぎが完了しました",
  claimedBody: "この端末の下書きはアカウントに保存されました。",
  claimErrorTitle: "引き継げませんでした",
  claimErrorHint: "電波の届く場所でもう一度お試しください。",
  sendErrorTitle: "メールを送れませんでした",
  sendErrorHint: "時間をおいてもう一度お試しください。",
  retryLabel: "もう一度試す",
};

export function deferredAuthLabels(overrides?: Partial<DeferredAuthLabels>): DeferredAuthLabels {
  return { ...DEFAULT_DEFERRED_AUTH_LABELS, ...overrides };
}
