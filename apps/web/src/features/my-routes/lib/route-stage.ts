import type { SavedRoute, SavedRouteStatus } from "@animichi/contract";

/**
 * The home list is the product's "home": every saved route, the stage it is in,
 * and the one step that stage offers. Where the step goes is a pure function of
 * the lifecycle status, so the card never guesses and the rule is testable
 * without a browser.
 */

/** Where a stage's next step lands: an editable draft returns to its chat. */
export type RouteNextDestination = "chat" | "detail";

/** The stage label a status renders, as a key into `Dict["home"]`. */
export type RouteStageCopyKey = "stage_draft" | "stage_saved" | "stage_completed";

/** The next-step button label a status renders, as a key into `Dict["home"]`. */
export type RouteNextStepCopyKey = "next_resume" | "next_start" | "next_revisit";

const NEXT_STEP_COPY = {
  draft: "next_resume",
  saved: "next_start",
  completed: "next_revisit",
} as const satisfies Record<SavedRouteStatus, RouteNextStepCopyKey>;

export function stageCopyKey(status: SavedRouteStatus): RouteStageCopyKey {
  return `stage_${status}`;
}

export function nextStepCopyKey(status: SavedRouteStatus): RouteNextStepCopyKey {
  return NEXT_STEP_COPY[status];
}

export function nextDestination(status: SavedRouteStatus): RouteNextDestination {
  return status === "draft" ? "chat" : "detail";
}

/** Newest edit first: the list answers "what was I working on", so `updated_at`
 * — never the wire order and never `saved_at` — decides. */
export function orderSavedRoutes(routes: readonly SavedRoute[]): readonly SavedRoute[] {
  return [...routes].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}
