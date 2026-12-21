import { createFileRoute } from "@tanstack/react-router";
import { popularCatalogOptions } from "../../api/hooks/use-bangumi-directory";
import { BangumiCatalogPage } from "../../features/bangumi-directory/BangumiCatalogPage";
import { catalogHead } from "../../features/bangumi-directory/lib/seo";
import { bangumiHueFor } from "../../features/itinerary-session/bangumi-hue";
import { DEFAULT_LOCALE, LOCALES, type Locale } from "../../i18n/locales";

function parseSearch(search: Record<string, unknown>): { readonly hl?: Locale } {
  const hl = search.hl;
  return typeof hl === "string" && (LOCALES as readonly string[]).includes(hl) ? { hl: hl as Locale } : {};
}

export const Route = createFileRoute("/anime/")({
  validateSearch: parseSearch,
  loaderDeps: ({ search }) => ({ hl: search.hl }),
  loader: async ({ deps, context }) => {
    await context.queryClient.query({ ...popularCatalogOptions(), staleTime: "static" });
    return { locale: deps.hl ?? DEFAULT_LOCALE };
  },
  head: ({ loaderData }) => catalogHead(loaderData?.locale ?? DEFAULT_LOCALE),
  component: AnimeCatalogRoute,
});

function AnimeCatalogRoute() {
  const { locale } = Route.useLoaderData();
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col px-4 py-8">
      <BangumiCatalogPage locale={locale} hueFor={bangumiHueFor} />
    </main>
  );
}
