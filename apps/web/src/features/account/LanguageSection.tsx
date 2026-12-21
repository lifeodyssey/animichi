/**
 * `LanguageSection` — the interface-language segmented row inside the
 * in-place Settings dialog (FE-T3C), the v4 successor of the retired
 * settings page's `LanguageSelect` dropdown. Three 44px pills (日本語 /
 * 中文 / EN), pure props: the host owns the locale and its persistence
 * (`lib/i18n/locale-storage` via `LocaleProvider`), this surface only
 * renders the choice and reports a new one. Selection swaps only the pill
 * tone classes — the roster and widths never change, so the zero-jump
 * contract holds here too.
 */

import "../../components/ui/ui.css";
import { cn } from "../../lib/utils";
import { LOCALES, LOCALE_LABELS, type Locale } from "../../i18n/locales";
import type { AccountCopyKey } from "./copy";

type Copy = Record<AccountCopyKey, string>;

export interface LanguageSectionProps {
  readonly locale: Locale;
  readonly onLocale: (locale: Locale) => void;
  readonly copy: Copy;
}

const PILL = "ui-tap v4-focus-ring inline-flex items-center justify-center rounded-full border px-4 text-caption font-medium transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none";

function LanguagePill({ locale, selected, onLocale }: Readonly<{ locale: Locale; selected: boolean; onLocale: (locale: Locale) => void }>) {
  const choose = () => { onLocale(locale); };
  const classes = cn(PILL, selected ? "border-inari bg-inari-soft text-ink" : "border-hairline bg-washi text-ink hover:bg-surface-subtle");
  return <button type="button" lang={locale} aria-pressed={selected} onClick={choose} className={classes}>{LOCALE_LABELS[locale]}</button>;
}

export function LanguageSection({ locale, onLocale, copy }: LanguageSectionProps) {
  return (
    <section aria-label={copy.languageSection} className="flex flex-col gap-1.5">
      <h3 className="text-caption font-semibold text-ink">{copy.languageSection}</h3>
      <div role="group" aria-label={copy.languageGroupLabel} className="flex flex-wrap gap-2">
        {LOCALES.map((item) => <LanguagePill key={item} locale={item} selected={item === locale} onLocale={onLocale} />)}
      </div>
    </section>
  );
}
