import { useSyncExternalStore } from "react";
import { isLocale, type Locale } from "./locales";

function watchDocumentLang(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
  return () => { observer.disconnect(); };
}

/** The language the page on screen has put the document in (`<html lang>`), for
 * what stands outside the page. `served` is the language the server sent. */
export function useDocumentLang(served: Locale): Locale {
  const lang = useSyncExternalStore(watchDocumentLang, () => document.documentElement.lang, () => served);
  return isLocale(lang) ? lang : served;
}
