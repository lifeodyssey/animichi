/**
 * `SettingsDialogHost` — the composition layer between the app's services
 * and the pure-props `SettingsDialog` (FE-T3C). This is where every effect
 * lives: credential storage + probe (`features/chat`'s `useByokSettings`,
 * consumed through the UI → feature direction), theme persistence
 * (`useThemeSwitcher`), locale (`LocaleProvider`), and Neon Auth auth.
 * It is a `components/` module precisely so it may compose multiple
 * features; nothing here has visual design of its own.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { SettingsDialog } from "../../features/account/SettingsDialog";
import { useAccountCopy } from "../../features/account/copy";
import { accountViewOf, emailClaimOf } from "../../features/account/lib/account-identity";
import { useThemeSwitcher } from "../../features/config/lib/theme-hooks";
import type { AccountCopyKey } from "../../features/account/copy";
import type { ByokCredentialStatus } from "../../features/account/lib/byok-view";
import type { ByokFormValues, ByokSectionProps } from "../../features/account/ByokSection";
import { currentChatConfig } from "../../features/chat/config";
import { useByokSettings } from "../../features/chat/use-byok-settings";
import type { ByokInlineError, ByokSettingsView } from "../../features/chat/use-byok-settings";
import { LoginModal } from "../../features/auth/ui/LoginModal";
import { useLocale, useSetLocale } from "../../i18n/LocaleProvider";
import { getAuthToken } from "../../lib/auth/auth-session";
import { useAuthStatus } from "../../lib/auth/session";

export interface SettingsDialogHostProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The page reload a successful sign-out ends in — injectable because
   * jsdom's `location.reload` is frozen, and because an integration seam
   * should be a parameter, not a global the test fights. Receives the
   * cleaned navigation target when sign-out must not reload the current URL
   * in place (`/settings?session=`, thread 1). */
  readonly reload?: (target?: string) => void;
  /** Where the magic-link sign-in returns the visitor. `/settings?session=`
   * carries the conversation the visitor came from (Devin r4 thread 5) —
   * without it, signing in from settings strands the thread. */
  readonly returnTarget?: string;
  /** The deep-link host's dialog chrome: the way back to the conversation
   * and the one-time deferred-save notice, both rendered INSIDE the dialog
   * because the modal backdrop inerts everything behind it (CI browser
   * `native-recovery-driver` + Devin thread 4). */
  readonly backHref?: string;
  readonly backLabel?: string;
  readonly notice?: string;
  /** Client-side navigation for the back anchor (thread 2): the deep-link
   * host passes the router's own navigate so a plain click never reloads
   * the document. */
  readonly onBack?: () => void;
}

/** The dialog's credential status, derived from the panel state: a validation
 * or probe failure reads as `failed`, a probed key as `valid`, a saved but
 * unprobed one as `stored`, and nothing as `none`. `egress_blocked` /
 * `invalid_request` collapse into `unreachable` — the server refuses to leak
 * provider specifics and the dialog's copy mirrors that refusal. */
function credentialStatus(saved: boolean, vision: boolean | null, error: ByokInlineError | null): ByokCredentialStatus {
  if (error === null) return saved ? storedOrValid(vision) : { kind: "none" };
  const failure = error === "egress_blocked" || error === "invalid_request" ? "unreachable" : error;
  return { kind: "failed", failure };
}

function storedOrValid(vision: boolean | null): ByokCredentialStatus {
  return vision !== null ? { kind: "valid", vision } : { kind: "stored", vision };
}

function keyErrorKey(error: ByokInlineError | null): AccountCopyKey | null {
  if (error === "key_required") return "errorKeyRequired";
  return error === "key_invalid" ? "errorKeyInvalid" : null;
}

/** The email of the live session, decoded locally off the cached JWT. */
function useAccountEmail(status: string): string | undefined {
  const [email, setEmail] = useState<string | undefined>(undefined);
  useEffect(() => {
    let active = true;
    if (status === "authenticated") void getAuthToken().then((token) => { if (active) setEmail(token === undefined ? undefined : emailClaimOf(token)); });
    return () => { active = false; };
  }, [status]);
  return email;
}

async function performSignOut(): Promise<boolean> {
  const { signOutSession } = await import("../../lib/auth/neon-auth");
  return signOutSession();
}

/** Where a successful sign-out reloads to — or `null` when a plain reload of
 * the current URL is correct. `/settings?session=<id>` is the one URL that
 * must NOT survive sign-out (Devin r5 thread 1): the session in it belongs to
 * the account being signed out of, and a reload that keeps it feeds the next
 * magic link a returnTarget claiming a chat adoption that can never happen —
 * `handleSessionAdopt` transfers nothing and the callback falsely reports a
 * missing chat. Everything else reloads in place. */
export function signOutReloadTarget(href: string): string | null {
  const url = new URL(href, "http://localhost");
  if (url.pathname !== "/settings" || !url.searchParams.has("session")) return null;
  url.searchParams.delete("session");
  const base = url.search === "" ? url.pathname : `${url.pathname}${url.search}`;
  return `${base}${url.hash}`;
}

/** Sign-out honors the port's boolean contract: only a `true` verdict reloads
 * the page (so every in-memory cache, the JWT cache included, is gone with
 * it). A `false` verdict or a rejected promise keeps the visitor exactly
 * where they are — the dialog stays open and the account section shows the
 * localized failure notice instead of a silent swallow. */
function settleSignOut(ok: boolean, reload: (target?: string) => void, setFailed: (failed: boolean) => void): void {
  if (!ok) {
    setFailed(true);
    return;
  }
  reload(signOutReloadTarget(window.location.href) ?? undefined);
}

function useSignOut(reload: (target?: string) => void): { readonly run: () => void; readonly failed: boolean } {
  const [failed, setFailed] = useState(false);
  const run = useCallback(() => {
    void performSignOut()
      .then((ok) => { settleSignOut(ok, reload, setFailed); })
      .catch(() => { setFailed(true); });
  }, [reload]);
  return { run, failed };
}

function useSignInDisclosure(): { readonly open: boolean; readonly show: () => void; readonly hide: () => void } {
  const [open, setOpen] = useState(false);
  const show = useCallback(() => { setOpen(true); }, []);
  const hide = useCallback(() => { setOpen(false); }, []);
  return { open, show, hide };
}

function useShowKey(): readonly [boolean, () => void] {
  const [showKey, setShowKey] = useState(false);
  const toggle = useCallback(() => { setShowKey((previous) => !previous); }, []);
  return [showKey, toggle];
}

function formValues(form: ByokSettingsView["form"]): ByokFormValues {
  return { provider: form.provider, apiKey: form.apiKey, model: form.model, baseUrl: form.baseUrl };
}

function byokHandlers(view: ByokSettingsView, onToggleShowKey: () => void): Pick<ByokSectionProps, "onProvider" | "onApiKey" | "onModel" | "onBaseUrl" | "onToggleShowKey" | "onSave" | "onClear"> {
  return { onProvider: view.setProvider, onApiKey: view.setApiKey, onModel: view.setModel, onBaseUrl: view.setBaseUrl, onToggleShowKey, onSave: view.save, onClear: view.clear };
}

function byokProps(view: ByokSettingsView, showKey: boolean, onToggleShowKey: () => void, keyLocked: boolean): Omit<ByokSectionProps, "copy"> {
  const status = { status: credentialStatus(view.saved, view.vision, view.error), testing: view.phase === "checking", showKey, keyErrorKey: keyErrorKey(view.error) };
  return { form: formValues(view.form), ...status, hasSavedKey: view.saved, keyLocked, ...byokHandlers(view, onToggleShowKey) };
}

function useHostServices(reload: (target?: string) => void) {
  const status = useAuthStatus();
  return { theme: useThemeSwitcher(), status, email: useAccountEmail(status), signIn: useSignInDisclosure(), signOut: useSignOut(reload), showKey: useShowKey(), locale: useLocale(), setLocale: useSetLocale() };
}

function dialogProps(open: boolean, onOpenChange: (open: boolean) => void, copy: ReturnType<typeof useAccountCopy>, services: ReturnType<typeof useHostServices>, byok: ByokSettingsView, chrome: Readonly<{ backHref?: string; backLabel?: string; notice?: string; onBack?: () => void }>) {
  return { open, onOpenChange, copy, ...chrome, ...bridgeProps(services, byok) };
}

function bridgeProps(services: ReturnType<typeof useHostServices>, byok: ByokSettingsView) {
  const [showKey, toggleShowKey] = services.showKey;
  return {
    byok: byokProps(byok, showKey, toggleShowKey, services.status !== "authenticated"),
    theme: { palette: services.theme.preference.palette, appearance: services.theme.preference.appearance, onPalette: services.theme.setPalette, onAppearance: services.theme.setAppearance },
    language: { locale: services.locale, onLocale: services.setLocale },
    account: { view: accountViewOf(services.status, services.email), onSignIn: services.signIn.show, onSignOut: services.signOut.run, signOutFailed: services.signOut.failed },
  };
}

/** The production default behind the reload seam: a plain reload, or — when
 * the sign-out flow passed a cleaned target (`/settings` with its signed-out
 * account's session stripped) — a same-document navigation to it, which is
 * itself a full reload. Exported so the seam's default can be exercised as a
 * unit — jsdom's reload throws a not-implemented navigation error, which is
 * precisely the evidence the call reaches the real `window.location`. */
export function defaultReload(target?: string): void {
  if (target === undefined) {
    window.location.reload();
    return;
  }
  window.location.replace(target);
}

export function SettingsDialogHost({ open, onOpenChange, reload = defaultReload, returnTarget = "/settings", backHref, backLabel, notice, onBack }: SettingsDialogHostProps) {
  const services = useHostServices(reload);
  /* `allowWrites` mirrors the entry lock (thread 1): the hook itself refuses
   * to persist a credential for anyone not signed in, so a Save handler
   * captured before sign-out can never write for the signed-out. */
  const baseUrl = useMemo(() => currentChatConfig().baseUrl, []);
  const byok = useByokSettings(baseUrl, undefined, services.status === "authenticated");
  const dialog = <SettingsDialog {...dialogProps(open, onOpenChange, useAccountCopy(), services, byok, { backHref, backLabel, notice, onBack })} />;
  return <>{dialog}<LoginModal open={services.signIn.open} onClose={services.signIn.hide} returnTarget={returnTarget} /></>;
}
