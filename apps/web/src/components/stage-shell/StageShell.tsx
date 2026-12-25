/**
 * `StageShell` — the responsive chrome of the v4 stage, rebuilt 1:1 on the
 * owner-approved Ryugi artboards (稲荷朱紅 × 京都和紙, Step 4A/4B). There is
 * NO horizontal top navbar at any width:
 *
 * - desktop (>= 1024px): Option 1 progressive left sidebar — the 232px
 *   expanded sidebar by default, folding to the 52px icon rail when a route
 *   requests it (`StageShellChrome`) or the visitor collapses it;
 * - tablet / half screen (768–1023px): always the 52px rail beside a fluid
 *   stage — never a squeezed three-column layout;
 * - phone (320–767px): the hollow-centre 44px top bar with its `=` drawer,
 *   and the centred 192×46px wordless glass capsule, which steps aside for
 *   the virtual keyboard and for routes that own the whole screen.
 *
 * Every settings trigger (sidebar account row, rail gear, drawer account
 * row) opens the host's `<dialog>` IN PLACE — never a navigation — and the
 * dialog returns focus to whichever trigger opened it. `StageShellMapProvider`
 * + `StageMapSlot` keep the one persistent canvas mounted across navigation;
 * the stage's single `<main>` stays the one scrollport, inside a bounded
 * viewport-height frame so the surfaces' `h-full` chains resolve.
 */

import { useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";
import "../../components/ui/ui.css";
import { cn } from "../../lib/utils";
import type { ShellCopyKey } from "./shell-copy";
import { CAPSULE_CLEARANCE, MobileCapsule, MobileTopBar } from "./MobileChrome";
import { MobileNavDrawer } from "./MobileNavDrawer";
import { StageRail } from "./StageRail";
import { StageShellChromeProvider, useStageShellChrome } from "./StageShellChrome";
import { StageMapSlot, StageShellMapProvider } from "./StageShellMapContext";
import { EmptyRecent, StageSidebar } from "./StageSidebar";
import { useTextEntryFocused } from "./use-text-entry-focus";

type Copy = Record<ShellCopyKey, string>;

export interface StageShellProps {
  readonly copy: Copy;
  readonly canvas?: ReactNode;
  /** Opens the host's in-place settings dialog; never a navigation. */
  readonly onOpenSettings: () => void;
  /** The account row's visible text; the guest posture when omitted. */
  readonly accountLabel?: string;
  /** The 進行中のしおり quick-resume list; a quiet hint when omitted. */
  readonly recent?: ReactNode;
  readonly children: ReactNode;
}

type FrameProps = StageShellProps & Readonly<{ pathname: string }>;

function StageBody({ copy, canvas, clearance, children }: Readonly<{ copy: Copy; canvas: ReactNode; clearance: boolean; children: ReactNode }>) {
  const slot = canvas === undefined || canvas === null ? null : <StageMapSlot label={copy.mapRegionLabel} />;
  return <div className="flex min-h-0 min-w-0 flex-1 flex-col">{slot}<main className={cn("min-h-0 flex-1 overflow-y-auto", clearance ? CAPSULE_CLEARANCE : "")}>{children}</main></div>;
}

function navPropsOf(props: FrameProps) {
  const accountLabel = props.accountLabel ?? props.copy.accountGuest;
  const recent = props.recent ?? <EmptyRecent copy={props.copy} />;
  return { copy: props.copy, pathname: props.pathname, onOpenSettings: props.onOpenSettings, accountLabel, recent };
}

type NavProps = ReturnType<typeof navPropsOf>;

/** The desktop and tablet side chrome: the 232px sidebar unless folded,
 * and the 52px rail (CSS decides which shows at which fold). */
function SideChrome({ nav }: Readonly<{ nav: NavProps }>) {
  const chrome = useStageShellChrome();
  const sidebar = chrome.railCollapsed ? null : <StageSidebar {...nav} onCollapse={chrome.toggleRail} />;
  return <>{sidebar}<StageRail copy={nav.copy} pathname={nav.pathname} collapsed={chrome.railCollapsed} onExpand={chrome.toggleRail} onOpenSettings={nav.onOpenSettings} /></>;
}

/** The capsule steps aside for the virtual keyboard and for routes that
 * own the whole phone screen. */
function useCapsuleHidden(): boolean {
  const { hideMobileCapsule } = useStageShellChrome();
  return useTextEntryFocused() || hideMobileCapsule;
}

function ShellFrame(props: FrameProps) {
  const capsuleHidden = useCapsuleHidden();
  const nav = navPropsOf(props);
  return (
    <div className="flex h-[100dvh] flex-col bg-washi text-ink md:flex-row">
      <SideChrome nav={nav} /><MobileTopBar copy={nav.copy} pathname={nav.pathname} menu={<MobileNavDrawer {...nav} />} />
      <StageBody copy={nav.copy} canvas={props.canvas} clearance={!capsuleHidden}>{props.children}</StageBody><MobileCapsule copy={nav.copy} pathname={nav.pathname} hidden={capsuleHidden} />
    </div>
  );
}

export function StageShell(props: StageShellProps) {
  const pathname = useLocation({ select: (location) => location.pathname });
  return (
    <StageShellChromeProvider pathname={pathname}>
      <StageShellMapProvider canvas={props.canvas ?? null}><ShellFrame {...props} pathname={pathname} /></StageShellMapProvider>
    </StageShellChromeProvider>
  );
}
