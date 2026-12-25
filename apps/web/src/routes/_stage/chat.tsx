import { createFileRoute } from "@tanstack/react-router";
import { ChatWorkbenchRouteView } from "../../components/workbench/ChatWorkbenchRouteView";
import { parseChatSearch } from "../../features/chat/search";
import { useSplashRelease } from "../../features/splash/splash-release";

export const Route = createFileRoute("/_stage/chat")({
  validateSearch: parseChatSearch,
  component: ChatRoute,
});

/* The workbench renders eagerly on the server — the route entry must carry
 * the real `[data-workbench]` shell in its HTML, so the first commit (which
 * releases the handoff splash) is the frame the destination actually
 * paints, per the splash contract in `features/splash/splash-release.ts`. */
function ChatRoute() {
  useSplashRelease();
  const search = Route.useSearch();
  return <ChatWorkbenchRouteView search={search} rawSearch={search} />;
}
