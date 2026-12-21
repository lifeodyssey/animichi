/**
 * `SettingsDialog` — the in-place settings surface of the v4 workbench
 * (FE-T3C): a native `<dialog>` (Base UI Dialog) that opens WITHOUT
 * navigating away from the current route, compositing the 44px zero-jump
 * BYOK controls, the zero-FOWT 3-theme switcher, the interface-language
 * row and the Neon Auth account panel.
 *
 * Pure props, deep-module seam: the host owns every effect — credential
 * storage, the probe, theme persistence, auth — and hands state plus
 * callbacks down. This surface never touches storage, network, or the
 * router.
 */

import { Link } from "@tanstack/react-router";
import { Dialog } from "../../components/ui/Dialog";
import type { Locale } from "../../i18n/locales";
import type { ThemeAppearance, ThemePalette } from "../config/lib/theme-storage";
import type { ByokProvider } from "../../lib/byok/byok-storage";
import type { AccountCopyKey } from "./copy";
import type { ByokCredentialStatus } from "./lib/byok-view";
import { AccountSection } from "./AccountSection";
import type { AccountView } from "./AccountSection";
import { ByokSection } from "./ByokSection";
import type { ByokFormValues } from "./ByokSection";
import { LanguageSection } from "./LanguageSection";
import { ThemeSection } from "./ThemeSection";

type Copy = Record<AccountCopyKey, string>;

export interface SettingsDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly copy: Copy;
  readonly byok: Readonly<{
    form: ByokFormValues;
    status: ByokCredentialStatus;
    hasSavedKey: boolean;
    testing: boolean;
    showKey: boolean;
    keyErrorKey: AccountCopyKey | null;
    onProvider: (provider: ByokProvider) => void;
    onApiKey: (value: string) => void;
    onModel: (value: string) => void;
    onBaseUrl: (value: string) => void;
    onToggleShowKey: () => void;
    onSave: () => void;
    onClear: () => void;
  }>;
  readonly theme: Readonly<{
    palette: ThemePalette;
    appearance: ThemeAppearance;
    onPalette: (palette: ThemePalette) => void;
    onAppearance: (appearance: ThemeAppearance) => void;
  }>;
  readonly language: Readonly<{ locale: Locale; onLocale: (locale: Locale) => void }>;
  readonly account: Readonly<{ view: AccountView; onSignIn?: () => void; onSignOut?: () => void; signOutFailed?: boolean }>;
}

/* The doorway footer is unreachable for a phone handed straight into
 * `/chat`, so the settings surface carries the legal links itself — the
 * invariant the retired settings page documented and kept. */
function LegalLinks({ copy }: Readonly<{ copy: Copy }>) {
  const link = "v4-focus-ring inline-flex min-h-11 items-center rounded-full text-caption font-medium text-ink-secondary underline underline-offset-4 hover:text-ink";
  return (
    <nav aria-label={copy.legalNavLabel} className="flex flex-wrap items-center gap-x-3 border-t border-hairline pt-1">
      <Link to="/terms" className={link}>{copy.termsLabel}</Link>
      <span aria-hidden="true" className="text-ink-secondary">·</span>
      <Link to="/privacy" className={link}>{copy.privacyLabel}</Link>
    </nav>
  );
}

function Sections({ copy, byok, theme, language, account }: Readonly<Omit<SettingsDialogProps, "open" | "onOpenChange">>) {
  return (
    <div className="flex flex-col gap-2.5">
      <ThemeSection palette={theme.palette} appearance={theme.appearance} onPalette={theme.onPalette} onAppearance={theme.onAppearance} copy={copy} />
      <LanguageSection locale={language.locale} onLocale={language.onLocale} copy={copy} />
      <ByokSection {...byok} copy={copy} />
      <AccountSection account={account.view} onSignIn={account.onSignIn} onSignOut={account.onSignOut} signOutFailed={account.signOutFailed} copy={copy} />
    </div>
  );
}

export function SettingsDialog({ open, onOpenChange, copy, ...sections }: SettingsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={copy.settingsTitle} description={copy.settingsDescription} closeLabel={copy.closeDialog} footer={<LegalLinks copy={copy} />}>
      <Sections copy={copy} {...sections} />
    </Dialog>
  );
}
