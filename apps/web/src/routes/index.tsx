import { useCallback, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AppHome } from "../components/home/AppHome";
import { makeSearchHandler } from "../components/home/search-target";
import { useMyRoutes } from "../features/my-routes/hooks";
import { DoorwaySummary } from "../features/seo/DoorwaySummary";
import { homeHead } from "../features/seo/head";
import { useChatHandoff } from "../features/splash/chat-handoff";
import type { SavedRoutesReading } from "../features/splash/index-arrival";
import { savedRoutesReading, shouldEnterChatOnArrival, shouldReleaseSplash } from "../features/splash/index-arrival";
import { useSplashRelease } from "../features/splash/splash-release";
import { LocaleProvider } from "../i18n/LocaleProvider";
import type { AuthStatus } from "../lib/auth/session";
import { useAuthStatus } from "../lib/auth/session";

export const Route = createFileRoute("/")({
  head: homeHead,
  component: HomeRoute,
});

function AuthedHome() {
  const navigate = useNavigate();
  return <AppHome onSearch={makeSearchHandler((target) => { void navigate(target); })} />;
}

/** Mobile's hand-off target. `replace` is required — a pushed entry would send
 * Back to `/`, which would bounce the visitor straight into chat again. Desktop
 * never fires it: there the doorway waits for its CTA. */
function useChatEntry(): () => void {
  const navigate = useNavigate();
  return useCallback(() => { void navigate({ to: "/chat", replace: true }); }, [navigate]);
}

/** The reading a `/` that issues no saved-route read reports: nothing has
 * answered, so the arrival rules wait exactly as for a read in flight. */
const SAVED_ROUTES_UNREAD: SavedRoutesReading = "pending";

/** Single root route, dual state: the home of the routes a signed-in visitor
 * owns (spec S5.5), the indexable doorway summary for everyone else — which is
 * also what the SSR pass renders, because auth resolves as `pending` on the
 * server.
 *
 * The arrival rule (`index-arrival.ts`) answers only once the auth probe has,
 * and for a signed-in visitor only once the saved-route read has too: an empty
 * list hands a mobile arrival to chat, a list with a route stays here, and a
 * failed read stays with the retry it offers. `/` releases the splash it is
 * covering only after that answer lands, so a slow read never uncovers the
 * doorway on its way to chat. */
export function HomeView() {
  const status = useAuthStatus();
  return status === "authenticated" ? <OwnedRoutesHome /> : <DoorwayHome status={status} />;
}

/** The doorway, and the arrivals it decides alone. It builds no saved-route
 * read: a disabled `useQuery` still creates its cache entry, and
 * the query SSR integration subscribes to every entry the server pass adds. */
function DoorwayHome({ status }: { readonly status: AuthStatus }) {
  useChatHandoff(useChatEntry(), shouldEnterChatOnArrival(status, SAVED_ROUTES_UNREAD));
  useSplashRelease(shouldReleaseSplash(status, SAVED_ROUTES_UNREAD));
  return <DoorwaySummary />;
}

/** `isAtHome` once it has been true, for as long as this component stays
 * mounted: that is the arrival decision `/` keeps, so a later read cannot take
 * it back. A remount is a new arrival and starts the hold over. */
function useStaysOnHome(isAtHome: boolean): boolean {
  const [hasStayedOnHome, setHasStayedOnHome] = useState(isAtHome);
  if (isAtHome && !hasStayedOnHome) setHasStayedOnHome(true);
  return hasStayedOnHome;
}

/** The home of the routes a signed-in visitor owns. Mounted only for them, so
 * the read exists only where it can answer and its states can decide.
 *
 * The first answer that lands the visitor on the list fixes that for as long as
 * this component is mounted (owner 2026-12-04): every read after it is a retry
 * of a list they are already looking at, so a retry in flight no longer covers
 * the page with the splash, and a retry that comes back empty stays on `/` with
 * the empty state instead of handing off to chat. The first arrival is decided
 * by `index-arrival.ts` exactly as before — the splash waits for the read, and
 * a phone with no route yet still enters chat. */
function OwnedRoutesHome() {
  const savedRoutes = useMyRoutes();
  const reading = savedRoutesReading(savedRoutes.isPending, savedRoutes.failed, savedRoutes.routes.length);
  const hasLandedOnHome = useStaysOnHome(shouldReleaseSplash("authenticated", reading));
  useChatHandoff(useChatEntry(), !hasLandedOnHome && shouldEnterChatOnArrival("authenticated", reading));
  useSplashRelease(hasLandedOnHome);
  return <AuthedHome />;
}

export function HomeRoute() {
  return (
    <LocaleProvider>
      <HomeView />
    </LocaleProvider>
  );
}
