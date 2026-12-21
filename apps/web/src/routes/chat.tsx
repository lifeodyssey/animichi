import { createFileRoute } from "@tanstack/react-router";
import { ChatWorkbenchRouteView } from "../components/workbench/ChatWorkbenchRouteView";
import { parseChatSearch } from "../features/chat/search";
import { useSplashRelease } from "../features/splash/splash-release";

export const Route = createFileRoute("/chat")({
  validateSearch: parseChatSearch,
  component: ChatRoute,
});

/** Chat is the mobile hand-off destination, so painting it is what releases the
 * splash still covering `/` (owner 2026-08-23). The v4 workbench composition
 * lives in `components/workbench/`; the raw search record rides along so
 * FE-T3D's `bangumiId`/`pointIds` handoff reaches it without touching this file. */
function ChatRoute() {
  useSplashRelease();
  const search = Route.useSearch();
  return <ChatWorkbenchRouteView search={search} rawSearch={search} />;
}
