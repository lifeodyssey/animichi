import { createFileRoute } from "@tanstack/react-router";
import { RouteDetailView } from "../../features/route-detail/components/RouteDetailView";
import { RouteDetailErrorState, RouteDetailPendingState, RouteSignInRequired } from "../../features/route-detail/components/RouteDetailStates";
import { signedInAndOwns } from "../../features/route-detail/route-access";
import { useDayClock, useRouteDetail } from "../../features/route-detail/hooks";
import { DEFAULT_LOCALE, LOCALES, type Locale } from "../../i18n/locales";

function parseSearch(search: Record<string, unknown>): { readonly hl?: Locale } {
  const hl = search.hl;
  if (typeof hl === "string" && (LOCALES as readonly string[]).includes(hl)) return { hl: hl as Locale };
  return {};
}

export const Route = createFileRoute("/routes/$routeId")({
  // The session lives in the browser (a Worker has no cookie jar), so the
  // loader runs there: on the server every visitor would look signed out.
  ssr: false,
  validateSearch: parseSearch,
  loaderDeps: ({ search }) => ({ hl: search.hl }),
  loader: async ({ params, deps, context }) => {
    const signedIn = await signedInAndOwns(context.queryClient, params.routeId);
    // `now` is sampled in the loader, not at render, so "today" holds still
    // across re-renders; `useDayClock` advances it at local midnight.
    return { locale: deps.hl ?? DEFAULT_LOCALE, now: new Date().toISOString(), signedIn };
  },
  errorComponent: RouteDetailErrorState,
  pendingComponent: RouteDetailPendingState,
  component: RouteDetailRoute,
});

function RouteDetailRoute() {
  const { locale, now, signedIn } = Route.useLoaderData();
  const { routeId } = Route.useParams();
  const { hl } = Route.useSearch();
  if (!signedIn) return <RouteSignInRequired routeId={routeId} hl={hl} />;
  return <SignedInRouteDetail routeId={routeId} locale={locale} now={now} />;
}

function SignedInRouteDetail({ routeId, locale, now }: { readonly routeId: string; readonly locale: Locale; readonly now: string }) {
  const detail = useRouteDetail(routeId);
  const dayNow = useDayClock(now);
  return <RouteDetailView detail={detail} locale={locale} now={dayNow} />;
}
