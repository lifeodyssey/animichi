/**
 * The collapsed 52px icon rail (Ryugi Desktop Option 1, Act 2, and the
 * whole 768–1023px tablet fold): expand toggle, ＋ new chat and the three
 * locked destinations stacked on top, the settings gear pinned at the
 * bottom opening the same in-place dialog. Every icon is wordless, so each
 * carries an `aria-label` and the anchored hover / focus tooltip.
 *
 * Visibility: always on the tablet fold; on desktop only while collapsed.
 * The expand toggle exists only on desktop — the tablet fold is the rail by
 * contract (no 232px sidebar squeezing the stage there).
 */

import { cn } from "../../lib/utils";
import type { ShellCopyKey } from "./shell-copy";
import { HAIRLINE_RIGHT, RailIconButton, RailIconLink, reloadsForNewChat } from "./shell-controls";
import { SHELL_NAV_ITEMS, isNavActive } from "./shell-nav";

type Copy = Record<ShellCopyKey, string>;

export interface StageRailProps {
  readonly copy: Copy;
  readonly pathname: string;
  readonly collapsed: boolean;
  readonly onExpand: () => void;
  readonly onOpenSettings: () => void;
}

function RailDestinations({ copy, pathname }: Readonly<{ copy: Copy; pathname: string }>) {
  return (
    <nav aria-label={copy.primaryNavLabel} className="flex flex-col items-center gap-1">
      {SHELL_NAV_ITEMS.map((item) => <RailIconLink key={item.to} to={item.to} icon={item.icon} label={copy[item.key]} active={isNavActive(pathname, item)} />)}
    </nav>
  );
}

function RailStack({ copy, pathname, onExpand }: Readonly<{ copy: Copy; pathname: string; onExpand: () => void }>) {
  return (
    <div className="flex flex-col items-center gap-1">
      <RailIconButton icon="panel" label={copy.expandSidebar} onClick={onExpand} className="max-lg:hidden" />
      <RailIconLink to="/chat" icon="plus" label={copy.newChat} active={false} reloadDocument={reloadsForNewChat(pathname)} />
      <RailDestinations copy={copy} pathname={pathname} />
    </div>
  );
}

const RAIL = "relative z-[var(--z-panel)] hidden h-full w-[52px] shrink-0 flex-col items-center justify-between bg-washi py-3.5 md:flex";

export function StageRail({ copy, pathname, collapsed, onExpand, onOpenSettings }: StageRailProps) {
  return (
    <aside aria-label={copy.railLabel} className={cn(RAIL, collapsed ? "" : "lg:hidden", HAIRLINE_RIGHT)}>
      <RailStack copy={copy} pathname={pathname} onExpand={onExpand} />
      <RailIconButton icon="settings" label={copy.settingsOpen} onClick={onOpenSettings} haspopup />
    </aside>
  );
}
