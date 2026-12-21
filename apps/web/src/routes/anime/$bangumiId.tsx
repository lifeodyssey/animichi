import { ORPCError } from "@orpc/client";
import type { QueryClient } from "@tanstack/react-query";
import { useQueryErrorResetBoundary } from "@tanstack/react-query";
import { createFileRoute, notFound, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { bangumiDirectoryOptions } from "../../api/hooks/use-bangumi-directory";
import { resolveOrigin } from "../../api/config";
import { currentRuntimeConfig } from "../../lib/runtime-config/provider";
import { StateNotice } from "../../components/ui";
import { BangumiDetailPage } from "../../features/bangumi-directory/BangumiDetailPage";
import { StateShell } from "../../features/bangumi-directory/StateShell";
import { directoryCopyFor } from "../../features/bangumi-directory/copy";
import { LocaleProvider, useLocale } from "../../i18n/LocaleProvider";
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
  codeSplitGroupings: [["component", "loader", "pendingComponent", "errorComponent"]],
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
  errorComponent: DetailErrorState,
  pendingComponent: DetailPendingState,
  component: BangumiDetailRoute,
});

function PinnedDetail({ bangumiId, hl }: Readonly<{ bangumiId: string; hl: Locale | undefined }>) {
  return (
    <LocaleProvider pinned={hl}>
      <main>
        <BangumiDetailPage bangumiId={bangumiId} hueFor={bangumiHueFor} />
      </main>
    </LocaleProvider>
  );
}

/* The page follows the language in force: `?hl=` when the URL pins one, the
 * visitor's own language otherwise — the loader's locale only ever feeds the
 * head, never the copy. */
function BangumiDetailRoute() {
  useRegisterDirectorySw();
  const { bangumiId } = Route.useParams();
  return <PinnedDetail bangumiId={bangumiId} hl={Route.useSearch().hl} />;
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

function DetailLoadFailed() {
  const copy = directoryCopyFor(useLocale());
  return <StateShell><StateNotice state="error" title={copy.errorTitle} hint={copy.errorHint} retryLabel={copy.retryLabel} onRetry={useRetry()} /></StateShell>;
}

function DetailErrorState() {
  const { hl } = Route.useSearch();
  return <LocaleProvider pinned={hl}><DetailLoadFailed /></LocaleProvider>;
}

function DetailLoading() {
  const copy = directoryCopyFor(useLocale());
  return <StateShell><StateNotice state="loading" label={copy.loadingLabel} rows={6} /></StateShell>;
}

function DetailPendingState() {
  const { hl } = Route.useSearch();
  return <LocaleProvider pinned={hl}><DetailLoading /></LocaleProvider>;
}
