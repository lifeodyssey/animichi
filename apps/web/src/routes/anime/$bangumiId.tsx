import { ORPCError } from "@orpc/client";
import type { QueryClient } from "@tanstack/react-query";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { bangumiDirectoryOptions } from "../../api/hooks/use-bangumi-directory";
import { resolveOrigin } from "../../api/config";
import { currentRuntimeConfig } from "../../lib/runtime-config/provider";
import { BangumiDetailPage } from "../../features/bangumi-directory/BangumiDetailPage";
import { useRegisterDirectorySw } from "../../features/bangumi-directory/register-sw";
import { bangumiHead, buildBangumiJsonLd } from "../../features/bangumi-directory/lib/seo";
import { bangumiHueFor } from "../../features/itinerary-session/bangumi-hue";
import { DEFAULT_LOCALE, LOCALES, type Locale } from "../../i18n/locales";

const BANGUMI_ID_PATTERN = /^\d+$/;

function notFoundError(): Error {
  return Object.assign(new Error("unknown bangumi id"), notFound());
}

function parseSearch(search: Record<string, unknown>): { readonly hl?: Locale } {
  const hl = search.hl;
  return typeof hl === "string" && (LOCALES as readonly string[]).includes(hl) ? { hl: hl as Locale } : {};
}

function siteOrigin(): string {
  const location = typeof window === "undefined" ? undefined : window.location;
  try {
    return resolveOrigin(currentRuntimeConfig().api, location);
  } catch {
    return "";
  }
}

function isWorkNotFound(error: unknown): boolean {
  return error instanceof ORPCError && error.defined && error.code === "WORK_NOT_FOUND";
}

async function loadOverview(queryClient: QueryClient, bangumiId: string) {
  try {
    return await queryClient.query({ ...bangumiDirectoryOptions(bangumiId), staleTime: "static" });
  } catch (error) {
    if (isWorkNotFound(error)) throw notFoundError();
    throw error;
  }
}

export const Route = createFileRoute("/anime/$bangumiId")({
  validateSearch: parseSearch,
  loaderDeps: ({ search }) => ({ hl: search.hl }),
  loader: async ({ params, deps, context }) => {
    if (!BANGUMI_ID_PATTERN.test(params.bangumiId)) throw notFoundError();
    const overview = await loadOverview(context.queryClient, params.bangumiId);
    const locale = deps.hl ?? DEFAULT_LOCALE;
    return {
      locale,
      indexable: overview.points_length > 0,
      jsonLd: buildBangumiJsonLd(overview, locale, siteOrigin()),
    };
  },
  head: ({ loaderData, params }) =>
    bangumiHead(loaderData?.locale ?? DEFAULT_LOCALE, params.bangumiId, siteOrigin(), {
      indexable: loaderData?.indexable ?? true,
      jsonLd: loaderData?.jsonLd ?? [],
    }),
  component: BangumiDetailRoute,
});

function BangumiDetailRoute() {
  useRegisterDirectorySw();
  const { bangumiId } = Route.useParams();
  const { locale } = Route.useLoaderData();
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col px-4 py-8">
      <BangumiDetailPage bangumiId={bangumiId} locale={locale} hueFor={bangumiHueFor} />
    </main>
  );
}
