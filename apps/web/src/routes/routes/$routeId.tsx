import { useQueryErrorResetBoundary } from "@tanstack/react-query";
import { createFileRoute, useParams, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { isUnauthorized } from "../../api/hooks/use-saved-route";
import { isRouteSignedInAndOwned } from "../../features/bangumi-directory/route-access";
import { SavedRouteSignInRequired } from "../../features/bangumi-directory/SavedRouteSignInRequired";
import { SavedRouteTimetablePage } from "../../features/bangumi-directory/SavedRouteTimetablePage";
import { directoryCopyFor } from "../../features/bangumi-directory/copy";
import { DEFAULT_LOCALE, LOCALES, type Locale } from "../../i18n/locales";
import { StateNotice } from "../../components/ui";

function parseSearch(search: Record<string, unknown>): { readonly hl?: Locale } {
  const hl = search.hl;
  return typeof hl === "string" && (LOCALES as readonly string[]).includes(hl) ? { hl: hl as Locale } : {};
}

export const Route = createFileRoute("/routes/$routeId")({
  // The session lives in the browser (a Worker has no cookie jar), so the
  // loader runs there: on the server every visitor would look signed out.
  ssr: false,
  validateSearch: parseSearch,
  loaderDeps: ({ search }) => ({ hl: search.hl }),
  loader: async ({ params, deps, context }) => {
    const signedIn = await isRouteSignedInAndOwned(context.queryClient, params.routeId, __ANIMICHI_DEV_MOCK__);
    return { locale: deps.hl ?? DEFAULT_LOCALE, hl: deps.hl, signedIn };
  },
  errorComponent: TimetableErrorState,
  pendingComponent: TimetablePendingState,
  component: TimetableRoute,
});

function TimetableRoute() {
  const { signedIn, locale, hl } = Route.useLoaderData();
  const { routeId } = Route.useParams();
  if (!signedIn) return <SavedRouteSignInRequired routeId={routeId} locale={locale} hl={hl} />;
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col px-4 py-8">
      <SavedRouteTimetablePage routeId={routeId} locale={locale} />
    </main>
  );
}

/** What the timetable shows when a read fails. A refusal for want of a
 * signed-in account (401/403 — the session expired after the first read) is
 * the sign-in wall, never the error page; every other failure offers retry. */
function TimetableErrorState({ error }: { readonly error?: unknown }) {
  const { routeId } = useParams({ strict: false });
  const { hl } = Route.useSearch();
  if (isUnauthorized(error) && routeId !== undefined) {
    return <SavedRouteSignInRequired routeId={routeId} locale={hl ?? DEFAULT_LOCALE} hl={hl} />;
  }
  return <TimetableLoadFailed />;
}

function useRetry(): () => void {
  const router = useRouter();
  const boundary = useQueryErrorResetBoundary();
  useEffect(() => {
    boundary.reset();
  }, [boundary]);
  return () => void router.invalidate();
}

function TimetableLoadFailed() {
  const onRetry = useRetry();
  const copy = directoryCopyFor(DEFAULT_LOCALE);
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col px-4 py-8">
      <StateNotice state="error" title={copy.errorTitle} hint={copy.errorHint} retryLabel={copy.retryLabel} onRetry={onRetry} />
    </main>
  );
}

function TimetablePendingState() {
  const copy = directoryCopyFor(DEFAULT_LOCALE);
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col px-4 py-8">
      <StateNotice state="loading" label={copy.loadingLabel} rows={6} />
    </main>
  );
}
