/**
 * `SettingsRouteView` — the `/settings` deep-link composition (FE-T3C): the
 * in-place `SettingsDialog` hosted on its own URL, so a magic link or a
 * shared URL can land directly in settings. Closing the dialog returns to
 * the conversation it came from (`?session=`, #1337), falling back to the
 * bare chat when there is none.
 *
 * Everything interactive lives INSIDE the dialog: the modal backdrop inerts
 * the host page behind it, so the back anchor and the one-time save-failure
 * notice are computed here and rendered inside the dialog body — reachable
 * to clicks and screen readers alike (native-recovery-driver, Devin thread 4).
 */

import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import "../../components/ui/ui.css";
import { useDict, useLocale } from "../../i18n/LocaleProvider";
import { consumeSaveFailureNotice } from "../../lib/auth/save-failure-notice";
import { shellCopyRecord } from "./shell-copy";
import { SettingsDialogHost } from "./SettingsDialogHost";

/** The one-time "route didn't save" notice the auth callback arms before
 * landing here (#482 residual 2), consumed on mount so a reload never
 * resurrects it. Returns its localized text at most once per arm. */
function useSaveFailureNotice(): string | undefined {
  const text = useDict().auth.callback_save_failed;
  const [visible, setVisible] = useState(false);
  useEffect(() => { if (consumeSaveFailureNotice()) setVisible(true); }, []);
  return visible ? text : undefined;
}

export function SettingsRouteView({ session }: Readonly<{ session: string | undefined }>) {
  const navigate = useNavigate();
  /* The hosted dialog only ever reports its close here — it mounts open and
   * nothing inside it re-opens it — so the boolean parameter is dead weight
   * and the callback is the navigation itself. */
  const close = useCallback(() => { void navigate({ to: "/chat", search: { session } }); }, [navigate, session]);
  /* The sign-in return target preserves the conversation id end to end
   * (thread 5): `/settings?session=<id>` is already a validated relative
   * path by construction — the session never leaves the URL shape. */
  const returnTarget = session === undefined ? "/settings" : `/settings?session=${encodeURIComponent(session)}`;
  const backHref = session === undefined ? "/chat" : `/chat?session=${encodeURIComponent(session)}`;
  /* The back anchor navigates in place (thread 2): a plain click must not
   * reload the document. Same destination `close` computes, same URL — only
   * the transport differs, and the raw href stays for modified clicks and
   * the native-driver selector. */
  const onBack = useCallback(() => { void navigate({ to: "/chat", search: session === undefined ? {} : { session } }); }, [navigate, session]);
  const notice = useSaveFailureNotice();
  const host = <SettingsDialogHost open onOpenChange={close} returnTarget={returnTarget} backHref={backHref} backLabel={shellCopyRecord(useLocale()).backToChat} notice={notice} onBack={onBack} />;
  return <main className="flex min-h-dvh flex-col bg-washi px-4 py-6">{host}</main>;
}
