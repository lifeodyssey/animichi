/**
 * MapLibre's UI-string table (`Map.Title`, control titles) ships English
 * defaults; MapLibre stamps `Map.Title` onto the canvas as its accessible
 * name. Localize the strings the app's map surfaces stamp for each app
 * locale so a browser-language check finds no foreign label on the map.
 */

import type { Locale } from "../../i18n/locales";

const MAP_UI_STRINGS: Readonly<Record<Locale, Readonly<Record<string, string>>>> = {
  ja: { "Map.Title": "地図" },
  zh: { "Map.Title": "地图" },
  en: { "Map.Title": "Map" },
};

/** The MapLibre locale patch for one app locale. */
export function mapUiLocale(locale: Locale): Record<string, string> {
  return { ...MAP_UI_STRINGS[locale] };
}
