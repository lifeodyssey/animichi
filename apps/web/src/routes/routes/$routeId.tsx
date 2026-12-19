import { createFileRoute } from "@tanstack/react-router";
import { SavedRoutePlan } from "../../features/chat/components/SavedRoutePlan";
import { RouteDetailView } from "../../features/route-detail/components/RouteDetailView";
import { RouteDetailErrorState, RouteDetailPendingState, RouteSignInRequired } from "../../features/route-detail/components/RouteDetailStates";
import { signedInAndOwns } from "../../features/route-detail/route-access";
import { useDayClock, useRouteDetail } from "../../features/route-detail/hooks";
import { buildRouteHead } from "../../features/seo/head";
import { LocaleProvider, useLocale } from "../../i18n/LocaleProvider";
import { LOCALES, type Locale } from "../../i18n/locales";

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
    const access = await signedInAndOwns(context.queryClient, params.routeId);
    // `now` is sampled in the loader, not at render, so "today" holds still
    // across re-renders; `useDayClock` advances it at local midnight.
    return { locale: deps.hl, now: new Date().toISOString(), ...access };
  },
  head: ({ loaderData }) =>
    buildRouteHead("savedRoute", {
      locale: loaderData?.locale,
      title: loaderData?.routeTitle,
    }),
  errorComponent: RouteDetailErrorState,
  pendingComponent: RouteDetailPendingState,
  component: RouteDetailRoute,
});

function RouteDetailRoute() {
  const { signedIn } = Route.useLoaderData();
  const { routeId } = Route.useParams();
  const { hl } = Route.useSearch();
  if (!signedIn) return <RouteSignInRequired routeId={routeId} hl={hl} />;
  return <LocaleProvider pinned={hl}><SignedInRouteDetail routeId={routeId} /></LocaleProvider>;
}

/** The page and the plan on it, two features' work, read one language. */
function SignedInRouteDetail({ routeId }: { readonly routeId: string }) {
  const detail = useRouteDetail(routeId);
  const now = useDayClock(Route.useLoaderData().now);
  const locale = useLocale();
  return (
    <RouteDetailView detail={detail} locale={locale} now={now}>
      <SavedRoutePlan itinerary={detail.itinerary} locale={locale} />
    </RouteDetailView>
  );
}
