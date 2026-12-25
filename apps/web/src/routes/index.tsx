import { useCallback, useEffect, useState } from "react";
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
import { hasSeenWelcome, isWelcomePinned } from "../lib/welcome-storage";
import { LocaleProvider } from "../i18n/LocaleProvider";
import type { AuthStatus } from "../lib/auth/session";
import { useAuthStatus } from "../lib/auth/session";

function parseIndexSearch(search: Record<string, unknown>): { readonly welcome?: number } {
  const raw = search.welcome;
  return raw === "1" || raw === 1 ? { welcome: 1 } : {};
}

export const Route = createFileRoute("/")({
  validateSearch: parseIndexSearch,
  head: homeHead,
  component: HomeRoute,
});

function AuthedHome() {
  const navigate = useNavigate();
  return <AppHome onSearch={makeSearchHandler((target) => { void navigate(target); })} />;
}

/** Hand-off target into `/chat`. `replace` keeps Back from bouncing off `/`. */
function useChatEntry(): () => void {
  const navigate = useNavigate();
  return useCallback(() => { void navigate({ to: "/chat", replace: true }); }, [navigate]);
}

const SAVED_ROUTES_UNREAD: SavedRoutesReading = "pending";

/** Returning visitors who previously clicked through the Welcome Curtain go
 * straight to `/chat` after hydration — unless `/?welcome=1` pins the curtain. */
function useReturningVisitorRedirect(enterChat: () => void, welcomePinned: boolean): void {
  useEffect(() => {
    if (!welcomePinned && hasSeenWelcome()) enterChat();
  }, [enterChat, welcomePinned]);
}

/** Single root route: `/?welcome=1` pins the zero-chrome Welcome Curtain;
 * signed-in visitors see their saved routes; first-time visitors see the
 * Welcome Curtain and returning visitors proceed directly to `/chat`. */
export function HomeView({ welcomeParam }: Readonly<{ welcomeParam?: string }> = {}) {
  const status = useAuthStatus();
  const pinned = isWelcomePinned(welcomeParam);
  if (pinned) return <PinnedWelcomeHome />;
  return status === "authenticated" ? <OwnedRoutesHome /> : <DoorwayHome status={status} />;
}

function PinnedWelcomeHome() {
  useSplashRelease(true);
  return <DoorwaySummary />;
}

function DoorwayHome({ status }: { readonly status: AuthStatus }) {
  const enterChat = useChatEntry();
  useReturningVisitorRedirect(enterChat, false);
  useChatHandoff(enterChat, shouldEnterChatOnArrival(status, SAVED_ROUTES_UNREAD));
  useSplashRelease(shouldReleaseSplash(status, SAVED_ROUTES_UNREAD));
  return <DoorwaySummary />;
}

function useStaysOnHome(isAtHome: boolean): boolean {
  const [hasStayedOnHome, setHasStayedOnHome] = useState(isAtHome);
  if (isAtHome && !hasStayedOnHome) setHasStayedOnHome(true);
  return hasStayedOnHome;
}

function OwnedRoutesHome() {
  const savedRoutes = useMyRoutes();
  const reading = savedRoutesReading(savedRoutes.isPending, savedRoutes.failed, savedRoutes.routes.length);
  const hasLandedOnHome = useStaysOnHome(shouldReleaseSplash("authenticated", reading));
  useChatHandoff(useChatEntry(), !hasLandedOnHome && shouldEnterChatOnArrival("authenticated", reading));
  useSplashRelease(hasLandedOnHome);
  return <AuthedHome />;
}

export function HomeRoute() {
  const search = Route.useSearch({ shouldThrow: false });
  const welcomeParam = search?.welcome === undefined ? undefined : String(search.welcome);
  return (
    <LocaleProvider>
      <HomeView welcomeParam={welcomeParam} />
    </LocaleProvider>
  );
}
