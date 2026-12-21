import { useQueryErrorResetBoundary } from "@tanstack/react-query";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { popularCatalogOptions } from "../../api/hooks/use-bangumi-directory";
import { StateNotice } from "../../components/ui";
import { BangumiCatalogPage } from "../../features/bangumi-directory/BangumiCatalogPage";
import { StateShell } from "../../features/bangumi-directory/StateShell";
import { directoryCopyFor } from "../../features/bangumi-directory/copy";
import { catalogHead } from "../../features/bangumi-directory/lib/seo";
import { bangumiHueFor } from "../../features/itinerary-session/bangumi-hue";
import { LocaleProvider, useLocale } from "../../i18n/LocaleProvider";
import { DEFAULT_LOCALE, LOCALES, type Locale } from "../../i18n/locales";

function parseSearch(search: Record<string, unknown>): { readonly hl?: Locale } {
  const hl = search.hl;
  return typeof hl === "string" && (LOCALES as readonly string[]).includes(hl) ? { hl: hl as Locale } : {};
}

export const Route = createFileRoute("/anime/")({
  codeSplitGroupings: [["component", "loader", "pendingComponent", "errorComponent"]],
  validateSearch: parseSearch,
  loaderDeps: ({ search }) => ({ hl: search.hl }),
  loader: async ({ deps, context }) => {
    await context.queryClient.query({ ...popularCatalogOptions(), staleTime: "static" });
    return { locale: deps.hl ?? DEFAULT_LOCALE };
  },
  head: ({ loaderData }) => catalogHead(loaderData?.locale ?? DEFAULT_LOCALE),
  errorComponent: CatalogErrorState,
  pendingComponent: CatalogPendingState,
  component: AnimeCatalogRoute,
});

/* The page follows the language in force: `?hl=` when the URL pins one, the
 * visitor's own language otherwise — the loader's locale only ever feeds the
 * head, never the copy. */
function AnimeCatalogRoute() {
  const { hl } = Route.useSearch();
  return (
    <LocaleProvider pinned={hl}>
      <main>
        <BangumiCatalogPage hueFor={bangumiHueFor} />
      </main>
    </LocaleProvider>
  );
}

/* Error and pending surfaces read the visitor's language the same way the
 * page does: `?hl=` when the URL pins one, the adopted locale otherwise. */
function useRetry(): () => void {
  const router = useRouter();
  const boundary = useQueryErrorResetBoundary();
  useEffect(() => {
    boundary.reset();
  }, [boundary]);
  return () => void router.invalidate();
}

function CatalogLoadFailed() {
  const copy = directoryCopyFor(useLocale());
  return <StateShell><StateNotice state="error" title={copy.errorTitle} hint={copy.errorHint} retryLabel={copy.retryLabel} onRetry={useRetry()} /></StateShell>;
}

function CatalogErrorState() {
  const { hl } = Route.useSearch();
  return <LocaleProvider pinned={hl}><CatalogLoadFailed /></LocaleProvider>;
}

function CatalogLoading() {
  const copy = directoryCopyFor(useLocale());
  return <StateShell><StateNotice state="loading" label={copy.loadingLabel} rows={5} /></StateShell>;
}

function CatalogPendingState() {
  const { hl } = Route.useSearch();
  return <LocaleProvider pinned={hl}><CatalogLoading /></LocaleProvider>;
}
