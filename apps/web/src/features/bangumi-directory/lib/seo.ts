/**
 * Pure SEO projections for the Bangumi directory routes — the v4 home of the
 * SEO equity the legacy `features/anime` head/structured-data builders
 * carried (SD-27): per-locale titles with locale-native keyword sets, the
 * closed trilingual hreflang graph, noindex on empty overviews, and the
 * honest JSON-LD graph derived from the `AnimeOverview` payload alone.
 */

import type { AnimeOverview, AnimeScene } from "@animichi/contract";
import { ANITABI_ATTRIBUTION, ANITABI_LICENSE_URL } from "@animichi/contract/anitabi-display";
import type { JsonLdNode, JsonLdScriptTag } from "../../../lib/json-ld";
import { jsonLdScripts } from "../../../lib/json-ld";
import { DEFAULT_LOCALE, LOCALES } from "../../../i18n/locales";
import type { DirectoryLocale } from "./types";

import type { HreflangLink } from "../../../lib/hreflang";
export type { HreflangLink };

const TITLE_BY_LOCALE: Readonly<Record<DirectoryLocale, (id: string) => string>> = {
  ja: (id) => `聖地巡礼マップと名場面ランキング｜作品${id} | Animichi`,
  zh: (id) => `圣地巡礼地图与取景地打卡指南｜作品${id} | Animichi`,
  en: (id) => `Anime Pilgrimage Map & Real-Life Locations | Title ${id} | Animichi`,
};

const CATALOG_TITLE_BY_LOCALE: Readonly<Record<DirectoryLocale, string>> = {
  ja: "聖地巡礼の作品一覧 | Animichi",
  zh: "圣地巡礼作品一览 | Animichi",
  en: "Anime Pilgrimage Directory | Animichi",
};

/** The locale-native detail title (keyword sets differ per locale by design). */
export function bangumiTitle(locale: DirectoryLocale, bangumiId: string): string {
  return TITLE_BY_LOCALE[locale](bangumiId);
}

/** The catalog index title. */
export function catalogTitle(locale: DirectoryLocale): string {
  return CATALOG_TITLE_BY_LOCALE[locale];
}

function bangumiUrl(origin: string, bangumiId: string, locale: DirectoryLocale): string {
  const path = `${origin}/anime/${bangumiId}`;
  return locale === DEFAULT_LOCALE ? path : `${path}?hl=${locale}`;
}

function alternate(hrefLang: string, href: string): HreflangLink {
  return { rel: "alternate", hrefLang, href };
}

/** The closed hreflang set: every locale plus the x-default fallback. */
export function bangumiAlternates(origin: string, bangumiId: string): HreflangLink[] {
  const links = LOCALES.map((locale) => alternate(locale, bangumiUrl(origin, bangumiId, locale)));
  return [...links, alternate("x-default", bangumiUrl(origin, bangumiId, DEFAULT_LOCALE))];
}

export interface BangumiHeadMeta {
  readonly title?: string;
  readonly name?: string;
  readonly content?: string;
}

/* The framework's `head` contract types its asset arrays as mutable, so the
 * head builders hand out mutable arrays; the data they wrap stays immutable
 * by construction. */
export interface BangumiHead {
  readonly meta: BangumiHeadMeta[];
  readonly links: HreflangLink[];
  readonly scripts: JsonLdScriptTag[];
}

function robotsMeta(indexable: boolean): readonly BangumiHeadMeta[] {
  return indexable ? [] : [{ name: "robots", content: "noindex" }];
}

/** The detail route head: title, robots and the hreflang closure. Empty
 * overviews are served but flagged noindex — no indexable soft-404s. */
export function bangumiHead(locale: DirectoryLocale, bangumiId: string, origin: string, options: { readonly indexable: boolean; readonly jsonLd?: readonly JsonLdNode[] }): BangumiHead {
  return {
    meta: [{ title: bangumiTitle(locale, bangumiId) }, ...robotsMeta(options.indexable)],
    links: bangumiAlternates(origin, bangumiId),
    scripts: jsonLdScripts(options.jsonLd ?? []),
  };
}

/** The catalog route head: title only — the index is one page, not localized by param. */
export function catalogHead(locale: DirectoryLocale): BangumiHead {
  return { meta: [{ title: catalogTitle(locale) }], links: [], scripts: [] };
}

const SCHEMA = "https://schema.org";
const HOME_LABEL: Readonly<Record<DirectoryLocale, string>> = { ja: "ホーム", zh: "首页", en: "Home" };
const WORK_LABEL: Readonly<Record<DirectoryLocale, string>> = { ja: "作品", zh: "作品", en: "Anime" };

function canonicalUrl(origin: string, bangumiId: string): string {
  return `${origin}/anime/${bangumiId}`;
}

function propertyValue(name: string, value: number | string): JsonLdNode {
  return { "@type": "PropertyValue", name, value };
}

function uniqueFacts(overview: AnimeOverview): JsonLdNode[] {
  return [
    propertyValue("pilgrimageSpotCount", overview.points_length),
    propertyValue("regionCount", overview.circles.length),
    propertyValue("famousSceneCount", overview.scenes.length),
    propertyValue("topRegions", overview.circles.map((circle) => circle.region).join(", ")),
  ];
}

function buildCreativeWork(overview: AnimeOverview, locale: DirectoryLocale, origin: string): JsonLdNode {
  const url = canonicalUrl(origin, overview.bangumi_id);
  return {
    "@context": SCHEMA, "@type": "CreativeWork", "@id": url, url,
    inLanguage: locale, name: bangumiTitle(locale, overview.bangumi_id),
    additionalProperty: uniqueFacts(overview),
  };
}

function listItem(position: number, name: string, item: string): JsonLdNode {
  return { "@type": "ListItem", position, name, item };
}

export function buildBreadcrumb(overview: AnimeOverview, locale: DirectoryLocale, origin: string): JsonLdNode {
  return {
    "@context": SCHEMA,
    "@type": "BreadcrumbList",
    itemListElement: [
      listItem(1, HOME_LABEL[locale], `${origin}/`),
      listItem(2, WORK_LABEL[locale], canonicalUrl(origin, overview.bangumi_id)),
    ],
  };
}

function sceneImage(scene: AnimeScene): JsonLdNode | null {
  if (scene.screenshot_url === null) return null;
  return {
    "@type": "ImageObject", "@id": scene.screenshot_url, contentUrl: scene.screenshot_url,
    name: scene.name, license: ANITABI_LICENSE_URL, creditText: scene.origin ?? ANITABI_ATTRIBUTION,
  };
}

export function buildSceneImages(overview: AnimeOverview): JsonLdNode[] {
  return overview.scenes.map(sceneImage).filter((node): node is JsonLdNode => node !== null);
}

/** The full honest JSON-LD graph: CreativeWork + BreadcrumbList + scene images. */
export function buildBangumiJsonLd(overview: AnimeOverview, locale: DirectoryLocale, origin: string): JsonLdNode[] {
  return [
    buildCreativeWork(overview, locale, origin),
    buildBreadcrumb(overview, locale, origin),
    ...buildSceneImages(overview),
  ];
}
