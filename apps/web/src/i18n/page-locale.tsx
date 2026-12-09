import { useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { LocaleProvider } from "./LocaleProvider";
import { isLocale, type Locale } from "./locales";

/** The `?hl=` the page was opened with, when it names a language. Read off the
 * location rather than a route match, so a page outside every route can ask. */
export function useNamedLocale(): Locale | undefined {
  const search: Readonly<Record<string, unknown>> = useLocation().search;
  const hl = search.hl;
  return typeof hl === "string" && isLocale(hl) ? hl : undefined;
}

/** The language of a page no route component has set one for: the one its link
 * names, else the visitor's. */
export function PageLocaleProvider({ children }: { readonly children: ReactNode }) {
  return <LocaleProvider pinned={useNamedLocale()}>{children}</LocaleProvider>;
}
