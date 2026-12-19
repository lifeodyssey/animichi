import { afterEach, describe, expect, it, vi } from "vitest";
import { buildRouteHead, type RouteHeadKey } from "../../../src/features/seo/head";
import { SITE_NAME, SITE_TITLE } from "../../../src/features/seo/site";
import { DEFAULT_LOCALE, LOCALES, type Locale } from "../../../src/i18n/locales";

const ALL_ROUTES: readonly RouteHeadKey[] = [
  "chat",
  "settings",
  "privacy",
  "terms",
  "authCallback",
  "savedRoute",
];

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * SUT: `buildRouteHead` in `src/features/seo/head.ts`.
 * Guards localized `<title>` formatting across all six routes and three locales,
 * SSR-safe fallback to DEFAULT_LOCALE, `{ title }`-only meta overrides, and
 * signed-in vs signed-out titles for saved route detail pages.
 */
describe("buildRouteHead", () => {
  it.each(LOCALES)("produces distinct, descriptive titles ending with | Animichi for all six routes in %s", (locale: Locale) => {
    const titles = ALL_ROUTES.map((route) => buildRouteHead(route, { locale }).meta[0]?.title);
    for (const title of titles) {
      expect(title).toBeDefined();
      expect(title).toMatch(new RegExp(`^.+ \\| ${SITE_NAME}$`));
      expect(title).not.toBe(SITE_TITLE);
    }
    expect(new Set(titles).size).toBe(ALL_ROUTES.length);
  });

  it("emits only the title tag in meta so ROOT_META social and viewport tags stay intact", () => {
    for (const route of ALL_ROUTES) {
      const head = buildRouteHead(route, { locale: "ja" });
      expect(head.meta).toHaveLength(1);
      expect(Object.keys(head.meta[0] ?? {})).toEqual(["title"]);
    }
  });

  it("produces distinct localized labels across ja, zh, and en for every route", () => {
    for (const route of ALL_ROUTES) {
      const localized = LOCALES.map((locale) => buildRouteHead(route, { locale }).meta[0]?.title);
      expect(new Set(localized).size).toBe(LOCALES.length);
    }
  });

  it("falls back to DEFAULT_LOCALE safely on the server when navigator is undefined", () => {
    vi.stubGlobal("navigator", undefined);
    for (const route of ALL_ROUTES) {
      expect(buildRouteHead(route)).toEqual(buildRouteHead(route, { locale: DEFAULT_LOCALE }));
    }
  });

  it("detects the browser locale via navigator.languages when locale is omitted", () => {
    vi.stubGlobal("navigator", { languages: ["en-US", "ja-JP"] });
    expect(buildRouteHead("settings")).toEqual(buildRouteHead("settings", { locale: "en" }));

    vi.stubGlobal("navigator", { languages: ["zh-CN"] });
    expect(buildRouteHead("privacy")).toEqual(buildRouteHead("privacy", { locale: "zh" }));
  });

  it("uses the saved route title followed by | Animichi when signed in", () => {
    const head = buildRouteHead("savedRoute", { locale: "en", title: "Suga Shrine loop" });
    expect(head).toEqual({ meta: [{ title: `Suga Shrine loop | ${SITE_NAME}` }] });
  });

  it("falls back to the localized saved-route label when title is omitted or blank", () => {
    for (const locale of LOCALES) {
      const expected = buildRouteHead("savedRoute", { locale });
      expect(buildRouteHead("savedRoute", { locale, title: undefined })).toEqual(expected);
      expect(buildRouteHead("savedRoute", { locale, title: "   " })).toEqual(expected);
    }
  });
});
