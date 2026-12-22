/**
 * FE v2 contract constants — the bounded dimensions of the v4 itinerary
 * Session. Every cap is a named constant with an explicit unit so the
 * boundary schemas enforce them by reference, never by literal.
 */

/** A guest Itinerary carries at most this many Points across every cluster. */
export const MAX_ITINERARY_POINTS = 50;

/** The curated Stage renders at most this many anchor stops at once. */
export const CURATED_STOP_LIMIT = 6;

/** Two Points closer than this many meters colocate into one stop group. */
export const COLOCATION_RADIUS_METERS = 15;

/** A stop group offers at most this many alternate Points to swap in. */
export const MAX_SWAP_CANDIDATES = 3;

/** How long a destructive command may be undone, in milliseconds. */
export const UNDO_WINDOW_MS = 6_000;

/** A clarification chip row offers at least this many choices. */
export const MIN_CLARIFY_CHOICES = 2;

/** A clarification chip row offers at most this many choices. */
export const MAX_CLARIFY_CHOICES = 6;

/** The longest free-text origin label the guest planner accepts. */
export const MAX_ORIGIN_LABEL_CHARS = 200;

/** The longest note one offline check-in entry may carry. */
export const MAX_CHECK_IN_NOTE_CHARS = 500;

/** One search-results row offers at most this many selectable Points. */
export const MAX_RESULT_POINTS = 6;
