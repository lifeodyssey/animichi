/**
 * The shell's shared controls. Every control keeps a 44×44px hit box while
 * its painted shape follows the artboard (40px rail squares, 40px nav pills,
 * a 32px "＋ 新規" chip): the transparent outer box is the target, the inner
 * span is the paint — so the tap floor is real geometry, not a pseudo-element
 * a hit test can miss.
 */

import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils";
import { ShellIcon } from "./ShellIcons";
import type { ShellIconName } from "./ShellIcons";

/** The hairline rule the artboard draws between shell regions: 1px, 0.5px
 * on a 2x screen (`--hairline`). */
export const HAIRLINE_RIGHT = "border-r-[length:var(--hairline)] border-separator";
export const HAIRLINE_BOTTOM = "border-b-[length:var(--hairline)] border-separator";
export const HAIRLINE_TOP = "border-t-[length:var(--hairline)] border-separator";

const RAIL_BOX = "v4-focus-ring group relative grid size-11 shrink-0 place-items-center rounded-[12px] no-underline";
const RAIL_PAINT = "grid size-10 place-items-center rounded-[10px] transition-colors duration-[var(--dur-press)] ease-[var(--ease-out)] motion-reduce:transition-none";
const TOOLTIP = "pointer-events-none absolute left-full top-1/2 z-[var(--z-controls)] ml-2 -translate-y-1/2 whitespace-nowrap rounded-[8px] bg-ink px-2.5 py-1 text-sm font-semibold text-washi opacity-0 shadow-bar transition-opacity duration-[var(--dur-exit)] group-hover:opacity-100 group-hover:duration-[var(--dur-enter)] group-focus-visible:opacity-100";

function railPaint(active: boolean): string {
  return cn(RAIL_PAINT, active ? "bg-surface-subtle text-ink" : "text-ink-secondary group-hover:bg-surface-subtle group-hover:text-ink");
}

/** The anchored desktop tooltip every wordless rail icon carries (DON'T 8).
 * Decorative to assistive tech: the control's `aria-label` already names it. */
function RailTooltip({ label }: Readonly<{ label: string }>) {
  return <span aria-hidden="true" className={TOOLTIP}>{label}</span>;
}

export function RailIconLink({ to, icon, label, active, reloadDocument }: Readonly<{ to: string; icon: ShellIconName; label: string; active: boolean; reloadDocument?: boolean }>) {
  return (
    <Link to={to} reloadDocument={reloadDocument} aria-label={label} aria-current={active ? "page" : undefined} className={RAIL_BOX}>
      <span className={railPaint(active)}><ShellIcon name={icon} /></span><RailTooltip label={label} />
    </Link>
  );
}

export function RailIconButton({ icon, label, onClick, haspopup, className }: Readonly<{ icon: ShellIconName; label: string; onClick: () => void; haspopup?: boolean; className?: string }>) {
  return (
    <button type="button" onClick={onClick} aria-label={label} aria-haspopup={haspopup === true ? "dialog" : undefined} className={cn(RAIL_BOX, className)}>
      <span className={railPaint(false)}><ShellIcon name={icon} /></span><RailTooltip label={label} />
    </button>
  );
}

/** A round 44px icon button on the subtle ground (the mobile top bar's
 * `=` and `＋`, `icon-btn-44`). */
export const ROUND_ICON = "v4-focus-ring grid size-11 shrink-0 place-items-center rounded-full bg-surface-subtle text-ink no-underline active:bg-fill";

/** Whether a start-a-fresh-chat control must reload the document: on `/chat`
 * itself the live session is mount-scoped, so an in-place navigation to the
 * same URL would keep it; from anywhere else a client navigation mints one. */
export function reloadsForNewChat(pathname: string): boolean {
  return pathname === "/chat";
}

export function NewChatLink({ pathname, label, className, children }: Readonly<{ pathname: string; label: string; className: string; children: ReactNode }>) {
  return <Link to="/chat" reloadDocument={reloadsForNewChat(pathname)} aria-label={label} className={className}>{children}</Link>;
}
