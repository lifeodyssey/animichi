/**
 * `StageShellHost` — the composition layer for the `_stage.tsx` layout: the
 * responsive `StageShell` plus the in-place `SettingsDialogHost` it
 * triggers. The dialog's open state lives here, in the layout that never
 * unmounts, so opening settings NEVER navigates away from the current route
 * and closing it lands the visitor exactly where they were. The auth posture
 * is read once here and feeds both the account row's label and the
 * auth-gated 進行中のしおり list.
 */

import { useCallback, useState } from "react";
import type { ReactNode } from "react";
import { useAuthStatus } from "../../lib/auth/session";
import { RecentRoutes } from "./RecentRoutes";
import { StageShell } from "./StageShell";
import { SettingsDialogHost } from "./SettingsDialogHost";
import { useShellCopy } from "./shell-copy";

export interface StageShellHostProps {
  readonly canvas?: ReactNode;
  readonly children: ReactNode;
}

function useShellAccount() {
  const copy = useShellCopy();
  const status = useAuthStatus();
  const accountLabel = status === "authenticated" ? copy.accountSignedIn : copy.accountGuest;
  return { copy, accountLabel, recent: <RecentRoutes copy={copy} status={status} /> };
}

export function StageShellHost({ canvas, children }: StageShellHostProps) {
  const [open, setOpen] = useState(false);
  const openSettings = useCallback(() => { setOpen(true); }, []);
  const shell = <StageShell {...useShellAccount()} canvas={canvas} onOpenSettings={openSettings}>{children}</StageShell>;
  return <>{shell}<SettingsDialogHost open={open} onOpenChange={setOpen} /></>;
}
