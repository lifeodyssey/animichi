import { useDict, useLocale, useSetLocale } from "./LocaleProvider";
import { LOCALES, LOCALE_LABELS, type Locale } from "./locales";

function LocaleButton({ code, active, onSelect }: Readonly<{ code: Locale; active: boolean; onSelect: (locale: Locale) => void }>) {
  return <button type="button" aria-pressed={active} onClick={() => { onSelect(code); }} className="locale-switcher__btn">{LOCALE_LABELS[code]}</button>;
}

/** Compact Animal Island language switcher (`ja` / `zh` / `en`) wired to
 * `LocaleProvider` persistence. Uses `role="group"` so pages preserve a single
 * primary `<nav>` landmark. */
export function LocaleSwitcher() {
  const locale = useLocale();
  const setLocale = useSetLocale();
  const label = useDict().settings.language;
  return (
    <div role="group" aria-label={label} className="locale-switcher">
      {LOCALES.map((code) => <LocaleButton key={code} code={code} active={code === locale} onSelect={setLocale} />)}
    </div>
  );
}
