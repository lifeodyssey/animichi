/**
 * `LanguageSection` — the interface-language row inside the in-place
 * Settings dialog, rebuilt to the same borderless iOS / Linear segmented
 * control as the theme rows (FE-T4 de-slop pass 1): one quiet recessed
 * track, three segments (日本語 / 中文 / EN), zero balloon outlines. Pure
 * props: the host owns the locale and its persistence (`lib/i18n/
 * locale-storage` via `LocaleProvider`), this surface only renders the
 * choice and reports a new one. Selection swaps only the tile tone classes
 * — the roster and widths never change, so the zero-jump contract holds.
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

const SEGMENT_BOX = "ui-tap v4-focus-ring inline-flex items-center justify-center rounded-[8px] border-0 bg-transparent p-0";

const SEGMENT_PAINT = "inline-flex h-9 w-full items-center justify-center rounded-[8px] px-2 text-[13px] font-medium transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none";
const SEGMENT_ACTIVE = "bg-surface font-semibold text-ink shadow-[0_1px_2px_rgb(0_0_0/0.08)]";
const SEGMENT_IDLE = "text-ink-secondary hover:text-ink";

function segmentPaint(selected: boolean): string {
  return cn(SEGMENT_PAINT, selected ? SEGMENT_ACTIVE : SEGMENT_IDLE);
}

function LanguageSegment({ locale, selected, onLocale }: Readonly<{ locale: Locale; selected: boolean; onLocale: (locale: Locale) => void }>) {
  const choose = () => { onLocale(locale); };
  return <button type="button" lang={locale} aria-pressed={selected} onClick={choose} className={SEGMENT_BOX}><span className={segmentPaint(selected)}>{LOCALE_LABELS[locale]}</span></button>;
}

export function LanguageSection({ locale, onLocale, copy }: LanguageSectionProps) {
  return (
    <section aria-label={copy.languageSection} className="flex flex-col gap-3">
      <h3 className="m-0 text-caption font-semibold text-ink">{copy.languageSection}</h3>
      <div role="group" aria-label={copy.languageGroupLabel} className="grid grid-cols-3 gap-0.5 rounded-[10px] bg-surface-subtle p-1">
        {LOCALES.map((item) => <LanguageSegment key={item} locale={item} selected={item === locale} onLocale={onLocale} />)}
      </div>
    </section>
  );
}
