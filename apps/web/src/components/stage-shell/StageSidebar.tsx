/**
 * The expanded 232px progressive sidebar (Ryugi Desktop Option 1, Act 1):
 * brand header with the collapse toggle and the "＋ 新規" chip, the three
 * locked destinations at a constant 600 weight (no 1px reflow between
 * active and idle), the 進行中のしおり quick-resume section, and the
 * bottom-left 44px account / settings trigger that opens the in-place
 * settings dialog.
 */

import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils";
import type { ShellCopyKey } from "./shell-copy";
import { HAIRLINE_BOTTOM, HAIRLINE_RIGHT, HAIRLINE_TOP, NewChatLink } from "./shell-controls";
import { ShellIcon } from "./ShellIcons";
import { SHELL_NAV_ITEMS, isNavActive } from "./shell-nav";
import type { ShellNavItem } from "./shell-nav";

type Copy = Record<ShellCopyKey, string>;

export interface ShellNavProps {
  readonly copy: Copy;
  readonly pathname: string;
  readonly onOpenSettings: () => void;
  readonly accountLabel: string;
  readonly recent: ReactNode;
}

const NAV_ROW = "v4-focus-ring group flex h-11 items-center rounded-[11px] no-underline";
const NAV_PAINT = "flex h-10 w-full items-center gap-[9px] rounded-[9px] px-2.5 text-sm font-semibold transition-colors duration-[var(--dur-press)] ease-[var(--ease-out)] motion-reduce:transition-none";

function navPaint(active: boolean): string {
  return cn(NAV_PAINT, active ? "bg-surface-subtle text-ink" : "text-ink-secondary group-hover:text-ink");
}

/** One labelled destination row — shared with the mobile drawer. */
export function NavRow({ item, pathname, copy, onNavigate }: Readonly<{ item: ShellNavItem; pathname: string; copy: Copy; onNavigate?: () => void }>) {
  const active = isNavActive(pathname, item);
  return (
    <Link to={item.to} onClick={onNavigate} aria-current={active ? "page" : undefined} className={NAV_ROW}>
      <span className={navPaint(active)}><ShellIcon name={item.icon} size={16} />{copy[item.key]}</span>
    </Link>
  );
}

export function NavRows({ pathname, copy, onNavigate }: Readonly<{ pathname: string; copy: Copy; onNavigate?: () => void }>) {
  return <nav aria-label={copy.primaryNavLabel} className="mt-3 flex flex-col">{SHELL_NAV_ITEMS.map((item) => <NavRow key={item.to} item={item} pathname={pathname} copy={copy} onNavigate={onNavigate} />)}</nav>;
}

/** The あにみち wordmark: vermilion torii dot + Kyoto Mincho, home to chat. */
export function Wordmark({ copy, onNavigate }: Readonly<{ copy: Copy; onNavigate?: () => void }>) {
  return (
    <Link to="/chat" onClick={onNavigate} aria-label={copy.wordmarkChat} className="v4-focus-ring inline-flex h-11 items-center gap-[7px] rounded-[10px] font-display text-lg font-semibold text-ink no-underline">
      <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full bg-inari" /><span lang="ja">あにみち</span>
    </Link>
  );
}

const NEW_CHAT_BOX = "v4-focus-ring group mt-2 flex h-11 w-full items-center rounded-[10px] no-underline";
const NEW_CHAT_PAINT = "inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-[8px] border border-hairline bg-surface px-3 text-sm font-semibold text-ink transition-colors duration-[var(--dur-press)] ease-[var(--ease-out)] group-hover:bg-surface-subtle motion-reduce:transition-none";

function NewChatButton({ copy, pathname }: Readonly<{ copy: Copy; pathname: string }>) {
  return (
    <NewChatLink pathname={pathname} label={copy.newChat} className={NEW_CHAT_BOX}>
      <span className={NEW_CHAT_PAINT}><ShellIcon name="plus" size={15} />{copy.newChat}</span>
    </NewChatLink>
  );
}

function CollapseButton({ copy, onCollapse }: Readonly<{ copy: Copy; onCollapse: () => void }>) {
  return (
    <button type="button" onClick={onCollapse} aria-label={copy.collapseSidebar} title={copy.collapseSidebar} className="v4-focus-ring group grid size-11 shrink-0 place-items-center rounded-[10px] text-ink-secondary">
      <span className="grid size-8 place-items-center rounded-[8px] group-hover:bg-surface-subtle group-hover:text-ink"><ShellIcon name="panel" size={16} /></span>
    </button>
  );
}

function SidebarBrand({ copy, pathname, onCollapse }: Readonly<{ copy: Copy; pathname: string; onCollapse: () => void }>) {
  return (
    <div className={cn("pb-2.5", HAIRLINE_BOTTOM)}>
      <div className="flex items-center justify-between px-1"><Wordmark copy={copy} /><CollapseButton copy={copy} onCollapse={onCollapse} /></div>
      <NewChatButton copy={copy} pathname={pathname} />
    </div>
  );
}

/** The bottom-left account / settings trigger: opens the in-place dialog,
 * which returns focus here on Escape or close. */
export function AccountTrigger({ label, onOpenSettings }: Readonly<{ label: string; onOpenSettings: () => void }>) {
  return (
    <button type="button" onClick={onOpenSettings} aria-haspopup="dialog" className="v4-focus-ring flex h-11 w-full items-center justify-between rounded-[10px] bg-surface-subtle px-2.5 text-sm font-semibold text-ink hover:bg-fill">
      <span className="truncate">{label}</span><ShellIcon name="settings" size={16} />
    </button>
  );
}

/** The quiet hint the 進行中のしおり section shows until a route is saved. */
export function EmptyRecent({ copy }: Readonly<{ copy: Copy }>) {
  return <p className="px-2.5 text-sm leading-snug text-ink-secondary">{copy.inProgressEmpty}</p>;
}

export function InProgressSection({ copy, recent }: Readonly<{ copy: Copy; recent: ReactNode }>) {
  return <section aria-label={copy.inProgressLabel}><h2 className="mb-1.5 mt-[18px] px-2.5 text-sm font-semibold text-ink-secondary">{copy.inProgressLabel}</h2>{recent}</section>;
}

export function StageSidebar(props: ShellNavProps & Readonly<{ onCollapse: () => void }>) {
  return (
    <aside aria-label={props.copy.sidebarLabel} className={cn("hidden h-full w-[232px] shrink-0 flex-col justify-between bg-washi px-3.5 py-[18px] lg:flex", HAIRLINE_RIGHT)}>
      <div><SidebarBrand copy={props.copy} pathname={props.pathname} onCollapse={props.onCollapse} /><NavRows pathname={props.pathname} copy={props.copy} /><InProgressSection copy={props.copy} recent={props.recent} /></div>
      <footer className={cn("pt-3", HAIRLINE_TOP)}><AccountTrigger label={props.accountLabel} onOpenSettings={props.onOpenSettings} /></footer>
    </aside>
  );
}
