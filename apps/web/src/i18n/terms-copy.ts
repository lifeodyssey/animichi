import en from "./dictionaries/terms.en.json";
import ja from "./dictionaries/terms.ja.json";
import zh from "./dictionaries/terms.zh.json";
import type { Locale } from "./locales";

export type TermsCopy = typeof ja;

/** The terms of service are long and read on one page, so they ship with that
 * page instead of in `DICTIONARIES`, which every page downloads. */
const TERMS: Record<Locale, TermsCopy> = { ja, zh, en };

export function termsFor(locale: Locale): TermsCopy {
  return TERMS[locale];
}
