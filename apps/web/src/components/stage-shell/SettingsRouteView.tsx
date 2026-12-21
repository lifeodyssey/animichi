/**
 * `SettingsRouteView` — the `/settings` deep-link composition (FE-T3C): the
 * in-place `SettingsDialog` hosted on its own URL, so a magic link or a
 * shared URL can land directly in settings. Closing the dialog returns to
 * the conversation it came from (`?session=`, #1337), falling back to the
 * bare chat when there is none.
 */

import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import "../../components/ui/ui.css";
import { useDict, useLocale } from "../../i18n/LocaleProvider";
import { consumeSaveFailureNotice } from "../../lib/auth/save-failure-notice";
import { shellCopyRecord } from "./shell-copy";
import { SettingsDialogHost } from "./SettingsDialogHost";

/** The one-time "route didn't save" status the auth callback arms before
 * landing here (#482 residual 2). Consumed on mount and cleared, so a reload
 * never resurrects it; `role="status"`, not `alert` — the login succeeded,
 * only the deferred save did not. */
function SaveFailureNotice() {
  const text = useDict().auth.callback_save_failed;
  const [visible, setVisible] = useState(false);
  useEffect(() => { if (consumeSaveFailureNotice()) setVisible(true); }, []);
  if (!visible) return null;
  return <p role="status" className="mt-2 w-fit rounded-xl border border-hairline bg-fox-soft px-4 py-2 text-caption font-medium text-fox-ink">{text}</p>;
}

const BACK_LINK = "ui-tap v4-focus-ring inline-flex w-fit items-center rounded-full text-caption font-medium text-ink-secondary no-underline hover:text-ink";

export function SettingsRouteView({ session }: Readonly<{ session: string | undefined }>) {
  const navigate = useNavigate();
  /* The hosted dialog only ever reports its close here — it mounts open and
   * nothing inside it re-opens it — so the boolean parameter is dead weight
   * and the callback is the navigation itself. */
  const close = useCallback(() => { void navigate({ to: "/chat", search: { session } }); }, [navigate, session]);
  const back = <Link to="/chat" search={{ session }} className={BACK_LINK}>← {shellCopyRecord(useLocale()).backToChat}</Link>;
  return <main className="flex min-h-dvh flex-col bg-washi px-4 py-6">{back}<SaveFailureNotice /><SettingsDialogHost open onOpenChange={close} /></main>;
}
