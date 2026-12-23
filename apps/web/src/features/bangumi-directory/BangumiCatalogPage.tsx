/**
 * `BangumiCatalogPage` — the composition wrapper of `/anime`. It owns what
 * the visual view must never touch: the catalog read (through the API hook),
 * the hue derivation supply, the controlled search state, and the navigation
 * callbacks. The view underneath stays pure-props.
 */

import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useLocale } from "../../i18n/LocaleProvider";
import { usePopularCatalog } from "../../api/hooks/use-bangumi-directory";
import { BangumiCatalogView } from "./BangumiCatalogView";
import { directoryCopyFor } from "./copy";
import { projectCatalogEntries, type HueDerivation } from "./lib/projection";
import type { DirectoryLocale } from "./lib/types";

export type BangumiCatalogPageProps = Readonly<{
  /** The one canonical hue derivation, supplied by the route composition. */
  hueFor: HueDerivation;
}>;

function useCatalogNavigation(): (bangumiId: string) => void {
  const navigate = useNavigate();
  return (bangumiId) => {
    void navigate({ to: "/anime/$bangumiId", params: { bangumiId } });
  };
}

function catalogViewProps(locale: DirectoryLocale, hueFor: HueDerivation, popular: ReturnType<typeof usePopularCatalog>, query: string, onQueryChange: (q: string) => void, onOpenBangumi: (id: string) => void) {
  return {
    entries: projectCatalogEntries(popular, hueFor, locale),
    copy: directoryCopyFor(locale),
    query,
    onQueryChange,
    onOpenBangumi,
    dataState: "ready" as const,
  };
}

/* The page speaks the language in force — the provider the route pins, never
 * a loader-time default: a visitor whose browser is zh or en reads the catalog
 * in their language even without a `?hl=`. */
export function BangumiCatalogPage({ hueFor }: BangumiCatalogPageProps) {
  const locale = useLocale();
  const popular = usePopularCatalog();
  const [query, setQuery] = useState("");
  const onOpenBangumi = useCatalogNavigation();
  return <BangumiCatalogView {...catalogViewProps(locale, hueFor, popular, query, setQuery, onOpenBangumi)} />;
}
