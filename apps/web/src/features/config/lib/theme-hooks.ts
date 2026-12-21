/**
 * The v4 theme hook for the in-place `SettingsDialog` (FE-T3C): palette +
 * appearance state owned by React, persisted through the
 * `features/config/lib/theme-storage` adapter, and applied to the document
 * through the adapter's one attribute stamper — the exact contract the
 * pre-hydration `THEME_BOOTSTRAP_SCRIPT` already established. Because the
 * script runs before first paint, the hook's adoption effect never changes
 * anything on a normal boot; it exists for hosts mounted without the script
 * and to stamp the attributes again after the visitor switches.
 *
 * The hook never rereads storage after mount: storage is the mount-time
 * seed, React state is the live value, and every write is the setter's —
 * the same one-way flow that healed the #1009 oscillation regression.
 *
 * `system` appearance follows the OS color scheme LIVE: the listener
 * re-derives the resolved attributes when the OS flips, so a visitor who
 * chose `system` never needs to touch the switch again.
 */

import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import {
  applyThemeAttributes,
  listenStoredSystemScheme,
  listenSystemScheme,
  readThemePreference,
  writeThemePreference,
} from "./theme-storage";
import type { ThemeAppearance, ThemePalette, ThemePreference } from "./theme-storage";

export interface ThemeSwitcherControl {
  readonly preference: ThemePreference;
  readonly setPalette: (palette: ThemePalette) => void;
  readonly setAppearance: (appearance: ThemeAppearance) => void;
}

type PreferenceUpdater = (update: (previous: ThemePreference) => ThemePreference) => void;

/** Adopt the stored/default preference once on mount, before paint, so a
 * host booted without the bootstrap script never flashes the defaults. */
function useAdoptedPreference(): [ThemePreference, React.Dispatch<React.SetStateAction<ThemePreference>>] {
  const [preference, setPreference] = useState<ThemePreference>({ palette: "torii", appearance: "system" });
  useLayoutEffect(() => { setPreference(readThemePreference()); }, []);
  return [preference, setPreference];
}

/** Stamp the document attributes whenever the live preference changes, and
 * re-stamp when the OS color scheme flips under a `system` appearance. */
function useApplyTheme(preference: ThemePreference): void {
  useEffect(() => { applyThemeAttributes(preference); }, [preference]);
  useEffect(() => listenSystemScheme(preference), [preference]);
}

function updatePreference(setPreference: PreferenceUpdater, partial: Partial<ThemePreference>): void {
  setPreference((previous) => ({ ...previous, ...partial }));
}

/** Document-level theme sync, mounted once in the root route: the system
 * appearance follows the OS across EVERY route, not just while a settings
 * surface is open. The settings dialog writes the preference through the
 * storage adapter; this listener re-reads the stored document at every OS
 * flip, so closing settings never freezes the document theme at its last
 * write. Storage is the one source of truth — there is nothing to sync
 * between this hook and the switcher beyond it. SSR-safe: effects only. */
export function useThemeDocumentSync(): void {
  useEffect(() => { applyThemeAttributes(readThemePreference()); }, []);
  useEffect(() => listenStoredSystemScheme(), []);
}

/** Palette + appearance control, persisted and document-applied. */
export function useThemeSwitcher(): ThemeSwitcherControl {
  const [preference, setPreferenceState] = useAdoptedPreference();
  useApplyTheme(preference);
  const setPreference = useCallback<PreferenceUpdater>((update) => {
    setPreferenceState((previous) => persistPreference(update(previous)));
  }, [setPreferenceState]);
  const setPalette = useCallback((palette: ThemePalette) => { updatePreference(setPreference, { palette }); }, [setPreference]);
  const setAppearance = useCallback((appearance: ThemeAppearance) => { updatePreference(setPreference, { appearance }); }, [setPreference]);
  return { preference, setPalette, setAppearance };
}

function persistPreference(next: ThemePreference): ThemePreference {
  writeThemePreference(next);
  return next;
}
