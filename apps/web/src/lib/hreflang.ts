/**
 * The one link shape every hreflang graph is built from (SD-27C): a
 * language-tagged URL pointing at the same page in another language, with
 * `x-default` naming the ja fallback. It lives in `lib` because both the
 * Bangumi directory's per-work alternates and the site-wide closure graph
 * build on it.
 */
export interface HreflangLink {
  readonly rel: "alternate";
  readonly hrefLang: string;
  readonly href: string;
}
