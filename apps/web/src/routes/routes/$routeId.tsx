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
import { StateShell } from "../../features/bangumi-directory/StateShell";
import { LocaleProvider, useLocale } from "../../i18n/LocaleProvider";

function parseSearch(search: Record<string, unknown>): { readonly hl?: Locale } {
  const hl = search.hl;
  return typeof hl === "string" && (LOCALES as readonly string[]).includes(hl) ? { hl: hl as Locale } : {};
}

export const Route = createFileRoute("/routes/$routeId")({
  codeSplitGroupings: [["component", "loader", "pendingComponent", "errorComponent"]],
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

function PinnedTimetable({ routeId, hl }: Readonly<{ routeId: string; hl: Locale | undefined }>) {
  return (
    <LocaleProvider pinned={hl}>
      <main>
        <SavedRouteTimetablePage routeId={routeId} />
      </main>
    </LocaleProvider>
  );
}

/* The timetable follows the language in force: `?hl=` when the URL pins one,
 * the visitor's own language otherwise — the loader's locale never feeds copy. */
function TimetableRoute() {
  const { signedIn, hl } = Route.useLoaderData();
  const { routeId } = Route.useParams();
  if (!signedIn) return <SavedRouteSignInRequired routeId={routeId} hl={hl} />;
  return <PinnedTimetable routeId={routeId} hl={hl} />;
}

/** What the timetable shows when a read fails. A refusal for want of a
 * signed-in account (401/403 — the session expired after the first read) is
 * the sign-in wall, never the error page; every other failure offers retry. */
function TimetableErrorState({ error }: { readonly error?: unknown }) {
  const { routeId } = useParams({ strict: false });
  const { hl } = Route.useSearch();
  if (isUnauthorized(error) && routeId !== undefined) {
    return <SavedRouteSignInRequired routeId={routeId} hl={hl} />;
  }
  return <TimetableLocalizedError />;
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
  const copy = directoryCopyFor(useLocale());
  return <StateShell><StateNotice state="error" title={copy.errorTitle} hint={copy.errorHint} retryLabel={copy.retryLabel} onRetry={useRetry()} /></StateShell>;
}

/* Error and pending surfaces read the visitor's language the same way the
 * page does: `?hl=` when the URL pins one, the adopted locale otherwise. */
function TimetableLocalizedError() {
  const { hl } = Route.useSearch();
  return <LocaleProvider pinned={hl}><TimetableLoadFailed /></LocaleProvider>;
}

function TimetableLoading() {
  const copy = directoryCopyFor(useLocale());
  return <StateShell><StateNotice state="loading" label={copy.loadingLabel} rows={6} /></StateShell>;
}

function TimetablePendingState() {
  const { hl } = Route.useSearch();
  return <LocaleProvider pinned={hl}><TimetableLoading /></LocaleProvider>;
}
