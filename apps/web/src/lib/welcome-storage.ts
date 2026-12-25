/**
 * First-visit vs. returning-visitor persistence for the `/` Welcome Curtain.
 * Pure client-side storage adapter under `src/lib/` (registered in
 * `STORAGE_ADAPTERS`) with SSR and private-mode guards: SSR stays
 * deterministic, `/?welcome=1` always pins the curtain, and a returning
 * visitor who previously clicked through goes straight to `/chat` after
 * hydration.
 */

export const WELCOME_SEEN_STORAGE_KEY = "animichi.welcome.seen";

export function hasSeenWelcome(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(WELCOME_SEEN_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function markWelcomeSeen(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(WELCOME_SEEN_STORAGE_KEY, "1");
  } catch {
    return undefined;
  }
}

export function isWelcomePinned(welcomeParam: string | number | undefined): boolean {
  if (welcomeParam === "1" || welcomeParam === 1) return true;
  if (typeof window === "undefined") return false;
  const raw = new URLSearchParams(window.location.search).get("welcome");
  return raw === "1" || raw === '"1"' || raw === "true";
}
