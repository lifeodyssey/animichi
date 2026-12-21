/**
 * The Senbon Torii welcome copy — exactly the three lines the splash and the
 * welcome frame render, in their own module so the root landing entry never
 * carries the walk surface's pill, switcher and progress copy the splash
 * does not render. The wordmark and tagline are the same Japanese words in
 * every locale (proper nouns stay Japanese, `lang="ja"` at render), so they
 * are plain constants; only the tunnel alt text is localized.
 */

export type WelcomeLocale = "ja" | "zh" | "en";

export const WELCOME_WORDMARK = "あにみち";
export const WELCOME_TAGLINE = "あの画面に、行こう。";

const TORII_ALT = { ja: "千本鳥居の参道", zh: "千本鸟居的参道", en: "The thousand torii gate path" } as const;

/** The torii tunnel alt text in one locale. */
export function welcomeToriiAlt(locale: WelcomeLocale): string {
  return TORII_ALT[locale];
}
