import { Suspense, lazy } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { parseChatSearch } from "../features/chat/search";
import { useSplashRelease } from "../features/splash/splash-release";

export const Route = createFileRoute("/chat")({
  validateSearch: parseChatSearch,
  component: ChatRoute,
});

/* The workbench composition loads on demand: `/chat` is a hand-off
 * destination and its entry chunk must stay within the release budget. */
const LazyWorkbench = lazy(async () => {
  const module = await import("../components/workbench/ChatWorkbenchRouteView");
  return { default: module.ChatWorkbenchRouteView };
});

/** The splash released on paint (owner 2026-08-23); the lazy boundary is above. */
function ChatRoute() {
  useSplashRelease();
  const search = Route.useSearch();
  return <Suspense fallback={null}><LazyWorkbench search={search} rawSearch={search} /></Suspense>;
}
