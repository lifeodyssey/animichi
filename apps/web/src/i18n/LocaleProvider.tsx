import type { ReactNode } from "react";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { type Dict, dictFor } from "./dictionaries";
import { readStoredLocale, writeStoredLocale } from "../lib/i18n/locale-storage";
import { DEFAULT_LOCALE, detectLocale, type Locale } from "./locales";

interface I18nValue {
  dict: Dict;
  locale: Locale;
  setLocale: (locale: Locale) => void;
}

const I18nContext = createContext<I18nValue | null>(null);

/** Applies `<html lang>` after mount so SSR output stays on DEFAULT_LOCALE. */
function useHtmlLang(locale: Locale): void {
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
}

/** A stored choice is an explicit act and outranks the browser's guess; with
 * nothing stored the visitor keeps following `navigator.languages`. */
function adoptedLocale(): Locale {
  return readStoredLocale() ?? detectLocale();
}

/** The language in force, plus the setter that also records the choice. A
 * `pinned` language (a page's own `?hl=`) is in force instead of the adopted one,
 * and follows the page when it changes. */
function useLocaleChoice(pinned?: Locale): Pick<I18nValue, "locale" | "setLocale"> {
  const [locale, setLocale] = useState<Locale>(pinned ?? DEFAULT_LOCALE);
  useEffect(() => { setLocale(pinned ?? adoptedLocale()); }, [pinned]);
  const choose = useCallback((next: Locale) => {
    writeStoredLocale(next);
    setLocale(next);
  }, []);
  return { locale, setLocale: choose };
}

export function LocaleProvider({ children, pinned }: { children: ReactNode; pinned?: Locale }) {
  const { locale, setLocale } = useLocaleChoice(pinned);
  useHtmlLang(locale);
  const value = useMemo<I18nValue>(() => ({ dict: dictFor(locale), locale, setLocale }), [locale, setLocale]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

function useI18n(): I18nValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error("useI18n must be used within a LocaleProvider");
  return value;
}

export function useDict(): Dict {
  return useI18n().dict;
}

export function useLocale(): Locale {
  return useI18n().locale;
}

export function useSetLocale(): (locale: Locale) => void {
  return useI18n().setLocale;
}
