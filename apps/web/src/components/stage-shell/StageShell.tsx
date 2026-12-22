/**
 * `StageShell` — the responsive workbench shell of the v4 surface (FE-T3C),
 * composed by the `_stage.tsx` pathless layout route across the six
 * owner-locked viewports (320/375/390/768/1280/1440).
 *
 * Posture, calm-minimal Kyoto washi:
 * - desktop (>= 1024px): one minimal top rail — the あにみち wordmark, the
 *   three workbench destinations and the settings trigger, hairline under;
 * - mobile (320-768px): a compact top bar plus a fixed bottom navigation
 *   bar with 44px-tall targets that never overflows horizontally at 320px;
 * - the in-place settings trigger opens the host's `<dialog>` in place —
 *   it NEVER navigates away from the current URL;
 * - `StageShellMapProvider` + `StageMapSlot` keep the one persistent
 *   `PointMapCanvas` mounted across navigation inside the shell.
 *
 * The active destination reads through `aria-current="page"` on its link —
 * the shell derives it from the router location so the nav state is never
 * a second, stale copy of the URL.
 */

import { Link, useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";
import "../../components/ui/ui.css";
import { cn } from "../../lib/utils";
import type { ShellCopyKey } from "./shell-copy";
import { StageMapSlot, StageShellMapProvider } from "./StageShellMapContext";

type Copy = Record<ShellCopyKey, string>;

export interface StageShellProps {
  readonly copy: Copy;
  readonly canvas?: ReactNode;
  /** Opens the host's in-place settings dialog; never a navigation. */
  readonly onOpenSettings: () => void;
  readonly children: ReactNode;
}

const NAV_LINK = "ui-tap v4-focus-ring inline-flex items-center justify-center rounded-full px-4 text-caption font-medium text-ink-secondary transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none hover:text-ink";

interface NavItem {
  readonly to: string;
  readonly key: ShellCopyKey;
}

const NAV_ITEMS: readonly NavItem[] = [
  { to: "/chat", key: "navWorkbench" },
  { to: "/anime", key: "navBangumi" },
  { to: "/routes", key: "navRoutes" },
];

/** A destination stays active on its child routes: `/routes/{id}` highlights
 * `Routes`, `/anime/{id}` highlights `Anime` (P1). */
function isActive(pathname: string, item: NavItem): boolean {
  return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

function NavLink({ item, pathname, copy }: Readonly<{ item: NavItem; pathname: string; copy: Copy }>) {
  const active = isActive(pathname, item);
  return <Link to={item.to} aria-current={active ? "page" : undefined} className={cn(NAV_LINK, active ? "bg-inari-soft text-ink" : "")}>{copy[item.key]}</Link>;
}

function NavLinks({ pathname, copy }: Readonly<{ pathname: string; copy: Copy }>) {
  return <>{NAV_ITEMS.map((item) => <NavLink key={item.to} item={item} pathname={pathname} copy={copy} />)}</>;
}

function Wordmark({ copy }: Readonly<{ copy: Copy }>) {
  return <Link to="/" aria-label={copy.wordmarkHome} className="v4-focus-ring ui-tap inline-flex items-center rounded-full text-prose font-bold text-ink no-underline"><span lang="ja">あにみち</span></Link>;
}

function SettingsTrigger({ onOpenSettings, copy }: Readonly<{ onOpenSettings: () => void; copy: Copy }>) {
  return (
    <button type="button" onClick={onOpenSettings} aria-label={copy.settingsOpen} className="ui-tap-icon v4-focus-ring inline-flex items-center justify-center rounded-full border border-hairline bg-washi text-ink hover:bg-surface-subtle">
      <span aria-hidden="true">⚙</span>
    </button>
  );
}

function TopRail(props: Readonly<{ pathname: string; onOpenSettings: () => void; copy: Copy }>) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b border-hairline bg-washi px-4">
      <Wordmark copy={props.copy} />
      <nav aria-label={props.copy.primaryNavLabel} className="max-lg:hidden flex-1 items-center justify-center gap-1 lg:flex"><NavLinks pathname={props.pathname} copy={props.copy} /></nav>
      <div className="flex flex-1 justify-end lg:flex-none"><SettingsTrigger onOpenSettings={props.onOpenSettings} copy={props.copy} /></div>
    </header>
  );
}

function BottomNav({ pathname, copy }: Readonly<{ pathname: string; copy: Copy }>) {
  return (
    <nav aria-label={copy.primaryNavLabel} className="fixed inset-x-0 bottom-0 z-30 max-lg:flex items-stretch justify-around border-t border-hairline bg-washi pb-[env(safe-area-inset-bottom)] lg:hidden">
      <NavLinks pathname={pathname} copy={copy} />
    </nav>
  );
}

function StageBody({ copy, canvas, children }: Readonly<{ copy: Copy; canvas: ReactNode; children: ReactNode }>) {
  const slot = canvas === undefined || canvas === null ? null : <StageMapSlot label={copy.mapRegionLabel} />;
  return <div className="flex min-h-0 flex-1 flex-col max-lg:pb-14">{slot}<main className="min-h-0 flex-1 overflow-y-auto">{children}</main></div>;
}

/* Bounded viewport height, not `min-h`: the percentage heights the
 * workbench surfaces use (`h-full`) only resolve when the column chain is
 * definite end to end — the shell's `<main>` stays the single scrollport. */
export function StageShell({ copy, canvas, onOpenSettings, children }: StageShellProps) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const rail = { pathname, onOpenSettings, copy };
  return (
    <StageShellMapProvider canvas={canvas ?? null}>
      <div className="flex h-[100dvh] flex-col bg-washi text-ink"><TopRail {...rail} /><StageBody copy={copy} canvas={canvas}>{children}</StageBody><BottomNav pathname={pathname} copy={copy} /></div>
    </StageShellMapProvider>
  );
}
