/**
 * The phone's `=` slide-over drawer: a Kyoto washi sheet from the left with
 * the wordmark, the three destinations, the 進行中のしおり quick-resume
 * links and the account / settings trigger. Base UI Dialog owns the modal
 * contract (trap, Escape, scroll lock, return focus to the `=` trigger).
 *
 * Settings from inside the drawer: the drawer closes FIRST and the settings
 * dialog opens only once the close has settled — by then focus is back on
 * the `=` trigger, so the settings dialog captures that trigger as its
 * opener and Escape lands the visitor exactly there, never on `<body>`.
 *
 * The drawer is open only at the path it was opened on, so any navigation
 * from inside it (a destination, a resume link) closes it by construction.
 */

import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { useCallback, useRef, useState } from "react";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils";
import type { ShellCopyKey } from "./shell-copy";
import { HAIRLINE_BOTTOM, HAIRLINE_TOP, ROUND_ICON } from "./shell-controls";
import { ShellIcon } from "./ShellIcons";
import { AccountTrigger, InProgressSection, NavRows, Wordmark } from "./StageSidebar";

type Copy = Record<ShellCopyKey, string>;

export interface MobileNavDrawerProps {
  readonly copy: Copy;
  readonly pathname: string;
  readonly accountLabel: string;
  readonly recent: ReactNode;
  readonly onOpenSettings: () => void;
}

const BACKDROP = "fixed inset-0 z-40 bg-overlay transition-opacity duration-[var(--dur-enter)] data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 data-[ending-style]:duration-[var(--dur-exit)] motion-reduce:transition-none md:hidden";
const SHEET = "fixed inset-y-0 left-0 z-50 flex w-[min(19rem,calc(100%-3rem))] flex-col bg-washi px-3.5 pb-[max(12px,env(safe-area-inset-bottom))] pt-[env(safe-area-inset-top)] shadow-postcard outline-none transition-transform duration-[var(--dur-enter)] ease-[var(--ease-drawer)] data-[ending-style]:-translate-x-full data-[starting-style]:-translate-x-full data-[ending-style]:duration-[var(--dur-exit)] motion-reduce:transition-none md:hidden";

function useDrawerOpen(pathname: string): readonly [boolean, (open: boolean) => void] {
  const [openAt, setOpenAt] = useState<string | null>(null);
  const setOpen = useCallback((open: boolean) => { setOpenAt(open ? pathname : null); }, [pathname]);
  return [openAt === pathname, setOpen];
}

/** Settings requested from the drawer wait for the drawer's close to settle. */
function useSettingsAfterClose(setOpen: (open: boolean) => void, onOpenSettings: () => void) {
  const pending = useRef(false);
  const request = useCallback(() => { pending.current = true; setOpen(false); }, [setOpen]);
  const settle = useCallback((open: boolean) => {
    if (open || !pending.current) return;
    pending.current = false;
    setTimeout(onOpenSettings, 0);
  }, [onOpenSettings]);
  return { request, settle };
}

function DrawerHeader({ copy, onNavigate }: Readonly<{ copy: Copy; onNavigate: () => void }>) {
  return (
    <div className={cn("flex h-14 shrink-0 items-center justify-between", HAIRLINE_BOTTOM)}>
      <Wordmark copy={copy} onNavigate={onNavigate} />
      <BaseDialog.Close aria-label={copy.menuClose} className={ROUND_ICON}><ShellIcon name="close" /></BaseDialog.Close>
    </div>
  );
}

function DrawerSheet({ props, close, requestSettings }: Readonly<{ props: MobileNavDrawerProps; close: () => void; requestSettings: () => void }>) {
  const body = useRef<HTMLDivElement>(null);
  return (
    <BaseDialog.Popup initialFocus={body} aria-label={props.copy.menuTitle} className={SHEET}>
      <DrawerHeader copy={props.copy} onNavigate={close} />
      <div ref={body} tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto px-0.5 outline-none"><NavRows pathname={props.pathname} copy={props.copy} onNavigate={close} /><InProgressSection copy={props.copy} recent={props.recent} /></div>
      <footer className={cn("shrink-0 pt-3", HAIRLINE_TOP)}><AccountTrigger label={props.accountLabel} onOpenSettings={requestSettings} /></footer>
    </BaseDialog.Popup>
  );
}

export function MobileNavDrawer(props: MobileNavDrawerProps) {
  const [open, setOpen] = useDrawerOpen(props.pathname);
  const settings = useSettingsAfterClose(setOpen, props.onOpenSettings);
  const sheet = <DrawerSheet props={props} close={() => { setOpen(false); }} requestSettings={settings.request} />;
  const trigger = <BaseDialog.Trigger aria-label={props.copy.menuOpen} className={ROUND_ICON}><ShellIcon name="menu" /></BaseDialog.Trigger>;
  const portal = <BaseDialog.Portal><BaseDialog.Backdrop className={BACKDROP} />{sheet}</BaseDialog.Portal>;
  return <BaseDialog.Root open={open} onOpenChange={(next) => { setOpen(next); }} onOpenChangeComplete={settings.settle}>{trigger}{portal}</BaseDialog.Root>;
}
