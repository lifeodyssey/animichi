/**
 * `StageShellHost` — the composition layer for the `_stage.tsx` layout
 * (FE-T3C): the responsive `StageShell` plus the in-place
 * `SettingsDialogHost` it triggers. The dialog's open state lives here, in
 * the layout that never unmounts, so opening settings NEVER navigates away
 * from the current route and closing it lands the visitor exactly where
 * they were.
 */

import { useCallback, useState } from "react";
import type { ReactNode } from "react";
import { StageShell } from "./StageShell";
import { SettingsDialogHost } from "./SettingsDialogHost";
import { useShellCopy } from "./shell-copy";

export interface StageShellHostProps {
  readonly canvas?: ReactNode;
  readonly children: ReactNode;
}

export function StageShellHost({ canvas, children }: StageShellHostProps) {
  const [open, setOpen] = useState(false);
  const openSettings = useCallback(() => { setOpen(true); }, []);
  const shell = <StageShell copy={useShellCopy()} canvas={canvas} onOpenSettings={openSettings}>{children}</StageShell>;
  return <>{shell}<SettingsDialogHost open={open} onOpenChange={setOpen} /></>;
}
