import type { AuthStatus } from "../../lib/auth/session";

/**
 * What the index route does on arrival: stay on the home list, or hand a mobile
 * visitor to `/chat`. The rule reads data, never the viewport — the viewport is
 * already locked into `data-splash-mobile-handoff` before first paint
 * (`splash-release.ts`) — and it is stated here, not inside a component, so the
 * decision can be exercised without a browser.
 */

/** How far the saved-route read has answered. */
export type SavedRoutesReading = "pending" | "failed" | "empty" | "filled";

export function savedRoutesReading(isPending: boolean, failed: boolean, count: number): SavedRoutesReading {
  if (isPending) return "pending";
  if (failed) return "failed";
  return count === 0 ? "empty" : "filled";
}

/**
 * A signed-out visitor's `/` is a doorway, so mobile keeps its hand-off. A
 * signed-in visitor's `/` is the home page of the routes they own: one route is
 * something to come back to, and a failed read stays put because the retry it
 * offers is the only way forward. `pending` waits — guessing either way would
 * navigate a reader away from a list that is about to arrive.
 */
export function shouldEnterChatOnArrival(status: AuthStatus, reading: SavedRoutesReading): boolean {
  if (status !== "authenticated") return status === "anonymous";
  return reading === "empty";
}

/**
 * Whether `/` has become the page the visitor stays on, so the splash covering
 * it may be released. A decision still in flight releases nothing: the auth
 * answer and, for a signed-in visitor, the saved-route read both land before
 * the page knows whether it is the destination or a hand-off. Releasing early
 * would uncover the doorway just before a slow read sends the visitor to chat.
 */
export function shouldReleaseSplash(status: AuthStatus, reading: SavedRoutesReading): boolean {
  if (status === "pending" || reading === "pending") return false;
  return !shouldEnterChatOnArrival(status, reading);
}
