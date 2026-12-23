/**
 * The phone chrome (320–767px), after the approved `m-flow-2-chat-draft`
 * artboard: a hollow-centre 44px top bar — `=` drawer on the left, `＋` new
 * pilgrimage on the right, an empty centre on the chat stage and a quiet
 * Kyoto Mincho title on secondary pages — and the centred 192×46px wordless
 * three-icon glass capsule floating over the stage.
 */

import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils";
import type { ShellCopyKey } from "./shell-copy";
import { NewChatLink, ROUND_ICON } from "./shell-controls";
import { ShellIcon } from "./ShellIcons";
import { SHELL_NAV_ITEMS, isNavActive, topBarTitleKey } from "./shell-nav";
import type { ShellNavItem } from "./shell-nav";

type Copy = Record<ShellCopyKey, string>;

function isRouteDetail(pathname: string): boolean {
  return pathname.startsWith("/routes/") && pathname !== "/routes";
}

function TopBarCentre({ copy, pathname }: Readonly<{ copy: Copy; pathname: string }>) {
  if (isRouteDetail(pathname)) {
    return <Link to="/routes" className="v4-focus-ring inline-flex h-11 min-w-0 items-center gap-1 rounded-full px-2 text-caption font-semibold text-ink no-underline"><span aria-hidden="true">‹</span><span className="truncate">{copy.routesBack}</span></Link>;
  }
  const titleKey = topBarTitleKey(pathname);
  return <p className="min-w-0 truncate font-display text-lg font-semibold text-ink">{titleKey === null ? null : copy[titleKey]}</p>;
}

export function MobileTopBar({ copy, pathname, menu }: Readonly<{ copy: Copy; pathname: string; menu: ReactNode }>) {
  return (
    <header className="flex shrink-0 items-center justify-between gap-2 bg-washi px-3.5 pt-[env(safe-area-inset-top)] md:hidden">
      <div className="flex h-11 items-center">{menu}</div><TopBarCentre copy={copy} pathname={pathname} />
      <NewChatLink pathname={pathname} label={copy.newChat} className={ROUND_ICON}><ShellIcon name="plus" /></NewChatLink>
    </header>
  );
}

/* The capsule's three cells are full-height 44px targets inside the 46px
 * glass pill (1px border each side); the active highlight is the inset
 * 38px surface pill the artboard paints, so the tap floor and the paint
 * never trade against each other. */
function CapsuleLink({ item, pathname, copy }: Readonly<{ item: ShellNavItem; pathname: string; copy: Copy }>) {
  const active = isNavActive(pathname, item);
  return (
    <Link to={item.to} aria-label={copy[item.key]} aria-current={active ? "page" : undefined} className={cn("v4-focus-ring relative grid place-items-center rounded-full no-underline", active ? "text-ink" : "text-ink-secondary")}>
      <span aria-hidden="true" className={cn("absolute inset-x-0 inset-y-[3px] rounded-full", active ? "bg-surface shadow-bar" : "")} />
      <span className="relative"><ShellIcon name={item.icon} /></span>
    </Link>
  );
}

const CAPSULE = "fixed bottom-[max(12px,env(safe-area-inset-bottom))] left-1/2 z-[var(--z-controls)] grid h-[46px] w-[192px] -translate-x-1/2 grid-cols-3 gap-1 rounded-full border border-glass-border bg-glass px-1 shadow-bar backdrop-blur-[16px] backdrop-saturate-[1.6] md:hidden";

export function MobileCapsule({ copy, pathname, hidden }: Readonly<{ copy: Copy; pathname: string; hidden: boolean }>) {
  if (hidden) return null;
  return <nav aria-label={copy.primaryNavLabel} data-shell-capsule="" className={CAPSULE}>{SHELL_NAV_ITEMS.map((item) => <CapsuleLink key={item.to} item={item} pathname={pathname} copy={copy} />)}</nav>;
}

/** The stage's bottom clearance while the capsule floats: its 46px height,
 * its 12px lift and a 12px breath, plus the device's home-indicator inset. */
export const CAPSULE_CLEARANCE = "max-md:pb-[calc(var(--size-capsule)+1.5rem+env(safe-area-inset-bottom))]";
