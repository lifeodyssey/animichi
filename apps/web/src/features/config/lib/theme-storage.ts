/**
 * Theme persistence adapter (issue #1009 AC2, upgraded in FE-T3C): the
 * **only** module allowed to touch `localStorage` for the v4 theme — the
 * seasonal palette (`torii` 稲荷朱紅 / `sora` 京の空 / `shinryoku` 新緑) and
 * the appearance mode (`system` / `light` / `dark`).
 *
 * Components and hooks never touch storage directly — they read and write
 * through these typed functions, so the source-level guard in
 * `tests/unit/state-ownership/architecture.test.ts` can keep the adapter
 * allowlist exact. SSR-safe: every accessor checks `window` first and
 * degrades to the defaults rather than throwing, and the storage access
 * itself is wrapped in `try`/`catch` for browsers whose storage accessor
 * raises a `SecurityError` (partitioned/blocked storage).
 *
 * Storage format: one JSON document under the single `animichi-theme` key,
 * so the palette and appearance never live in two independently-stale
 * channels. Legacy plain-string values migrate forward: a stored `"day"` /
 * `"night"` (the retired 3rd-generation day/night switch) reads as the
 * torii palette with a light/dark appearance, and the next write replaces
 * the string with the v2 document. Garbage or foreign objects degrade to
 * the `torii` + `system` defaults without throwing.
 */

/** The seasonal palettes the v4 token layer (`styles/v4-tokens.css`) ships. */
export type ThemePalette = "torii" | "sora" | "shinryoku";

/** The appearance choice; `system` follows the OS color scheme live. */
export type ThemeAppearance = "system" | "light" | "dark";

export interface ThemePreference {
  readonly palette: ThemePalette;
  readonly appearance: ThemeAppearance;
}

/** The key the pre-hydration bootstrap script embeds too. */
export const THEME_STORAGE_KEY = "animichi-theme";

export const DEFAULT_THEME_PREFERENCE: ThemePreference = { palette: "torii", appearance: "system" };

export function isThemePalette(value: unknown): value is ThemePalette {
  return value === "torii" || value === "sora" || value === "shinryoku";
}

export function isThemeAppearance(value: unknown): value is ThemeAppearance {
  return value === "system" || value === "light" || value === "dark";
}

function themeStore(): Storage | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function isDocument(value: unknown): value is { palette: unknown; appearance: unknown } {
  return typeof value === "object" && value !== null && "palette" in value && "appearance" in value;
}

/** The retired 3rd-generation day/night value migrates to a v4 preference. */
function migratedLegacy(raw: string): ThemePreference | null {
  if (raw === "night") return { palette: "torii", appearance: "dark" };
  if (raw === "day") return { palette: "torii", appearance: "light" };
  return null;
}

function validDocument(parsed: unknown): ThemePreference | null {
  if (!isDocument(parsed) || !isThemePalette(parsed.palette) || !isThemeAppearance(parsed.appearance)) return null;
  return { palette: parsed.palette, appearance: parsed.appearance };
}

function parseDocument(raw: string): ThemePreference | null {
  const legacy = migratedLegacy(raw);
  if (legacy !== null) return legacy;
  try {
    return validDocument(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** `null` when absent, during SSR, storage is blocked, or the value is garbage. */
export function readStoredThemePreference(): ThemePreference | null {
  const store = themeStore();
  if (store === undefined) return null;
  try {
    const raw = store.getItem(THEME_STORAGE_KEY);
    return raw === null ? null : parseDocument(raw);
  } catch {
    return null;
  }
}

/** The stored preference, or the torii/system defaults when nothing valid is stored. */
export function readThemePreference(): ThemePreference {
  return readStoredThemePreference() ?? DEFAULT_THEME_PREFERENCE;
}

/** Persist the choice; a no-op when storage is unavailable. */
export function writeThemePreference(preference: ThemePreference): void {
  const store = themeStore();
  if (store === undefined) return;
  try {
    store.setItem(THEME_STORAGE_KEY, JSON.stringify(preference));
  } catch {
    // Storage unavailable or over quota — the theme just won't survive reload.
  }
}

/** The OS color scheme, resolved live; SSR and absent `matchMedia` resolve light. */
export function systemAppearanceIsDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** The concrete appearance the token layer applies for a preference. */
export function resolveAppearance(preference: ThemePreference): "light" | "dark" {
  if (preference.appearance === "system") return systemAppearanceIsDark() ? "dark" : "light";
  return preference.appearance;
}

/** Re-stamp the attributes when the OS color scheme changes; the caller's
 * effect cleanup detaches. SSR and absent `matchMedia` simply never listen —
 * the bootstrap resolved once at boot and nothing live-updates. */
export function listenSystemScheme(preference: ThemePreference, root?: HTMLElement): (() => void) | undefined {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
  const query = window.matchMedia("(prefers-color-scheme: dark)");
  const restamp = () => { applyThemeAttributes(preference, root); };
  query.addEventListener("change", restamp);
  return () => { query.removeEventListener("change", restamp); };
}

/** Like `listenSystemScheme`, but for the document-level sync the root route
 * owns: the preference is re-read from storage at every OS flip rather than
 * captured, so a theme written by a settings dialog — possibly long closed —
 * is the one the listener keeps applying. */
export function listenStoredSystemScheme(root?: HTMLElement): (() => void) | undefined {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
  const query = window.matchMedia("(prefers-color-scheme: dark)");
  const restamp = () => { applyThemeAttributes(readThemePreference(), root); };
  query.addEventListener("change", restamp);
  return () => { query.removeEventListener("change", restamp); };
}

/** The exact attribute contract `styles/v4-tokens.css` reads: `data-palette`
 * always, `data-appearance` only in dark, and the legacy `data-theme` mirror
 * (`night`/`day`) for third-generation surfaces that still key on it. */
export function applyThemeAttributes(preference: ThemePreference, root: HTMLElement = document.documentElement): void {
  const resolved = resolveAppearance(preference);
  root.dataset.palette = preference.palette;
  if (resolved === "dark") root.dataset.appearance = "dark";
  else delete root.dataset.appearance;
  root.dataset.theme = resolved === "dark" ? "night" : "day";
}
