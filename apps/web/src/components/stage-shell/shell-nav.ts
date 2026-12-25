/**
 * The one fixed destination roster every shell surface renders — the 232px
 * sidebar, the 52px rail, the 192×46px mobile capsule and the mobile drawer
 * map to exactly these three, in this order (Ryugi DESIGN.md, 全站导航目的地
 * 固定枚举). The active destination derives from the router location, so the
 * nav state is never a second, stale copy of the URL.
 */

import type { ShellCopyKey } from "./shell-copy";
import type { ShellIconName } from "./ShellIcons";

export interface ShellNavItem {
  readonly to: "/chat" | "/routes" | "/anime";
  readonly key: ShellCopyKey;
  readonly icon: ShellIconName;
}

export const SHELL_NAV_ITEMS: readonly ShellNavItem[] = [
  { to: "/chat", key: "navChat", icon: "chat" },
  { to: "/routes", key: "navRoutes", icon: "routes" },
  { to: "/anime", key: "navWorks", icon: "works" },
];

/** A destination stays active on its child routes: `/routes/{id}` keeps
 * マイしおり lit, `/anime/{id}` keeps 作品・聖地名鑑 lit. */
export function isNavActive(pathname: string, item: ShellNavItem): boolean {
  return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

/** The mobile top bar's quiet centre title: empty on the chat stage (the
 * hollow-centre posture), the destination's name on every secondary page. */
export function topBarTitleKey(pathname: string): ShellCopyKey | null {
  const item = SHELL_NAV_ITEMS.find((candidate) => candidate.to !== "/chat" && isNavActive(pathname, candidate));
  return item === undefined ? null : item.key;
}
