/**
 * `RecentRoutes` — the 進行中のしおり quick-resume links in the sidebar and
 * the mobile drawer. The saved-routes read fires ONLY for a settled
 * signed-in visitor (a guest or a pending session has no Bearer token, so a
 * request would be a guaranteed 401), and it shares the `/routes` library's
 * query, so the shell never adds a second round trip for the same list.
 */

import { Link } from "@tanstack/react-router";
import type { SavedRoute } from "@animichi/contract";
import { useMyRoutes } from "../../features/my-routes/hooks";
import type { AuthStatus } from "../../lib/auth/session";
import type { ShellCopyKey } from "./shell-copy";
import { stopCountLabel } from "./shell-copy";
import { EmptyRecent } from "./StageSidebar";

type Copy = Record<ShellCopyKey, string>;

/** How many saved routes the quick-resume list surfaces: the sidebar is a
 * launcher, the full library lives at `/routes`. */
const RECENT_ROUTE_LIMIT = 3;

function RecentRow({ route, copy }: Readonly<{ route: SavedRoute; copy: Copy }>) {
  return (
    <li><Link to="/routes/$routeId" params={{ routeId: route.id }} className="v4-focus-ring group flex h-11 items-center rounded-[11px] no-underline">
      <span className="flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-[9px] px-2.5 text-sm font-semibold text-ink-secondary group-hover:bg-surface-subtle group-hover:text-ink"><span className="truncate">{route.title}</span><span className="tnum shrink-0 font-medium text-ink-muted">{stopCountLabel(copy.stopCount, route.point_ids.length)}</span></span>
    </Link></li>
  );
}

function SignedInRecentRoutes({ copy }: Readonly<{ copy: Copy }>) {
  const routes = useMyRoutes(true).routes.slice(0, RECENT_ROUTE_LIMIT);
  if (routes.length === 0) return <EmptyRecent copy={copy} />;
  return <ul className="m-0 flex list-none flex-col p-0">{routes.map((route) => <RecentRow key={route.id} route={route} copy={copy} />)}</ul>;
}

export function RecentRoutes({ copy, status }: Readonly<{ copy: Copy; status: AuthStatus }>) {
  if (status !== "authenticated") return <EmptyRecent copy={copy} />;
  return <SignedInRecentRoutes copy={copy} />;
}
