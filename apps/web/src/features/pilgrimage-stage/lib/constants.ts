/**
 * Named constants for the pilgrimage-stage surfaces — every cap carries
 * explicit units (ub-mode). Values that bound the wire shape are re-exported
 * from the contract; values that are pure presentation live only here.
 */

export { CURATED_STOP_LIMIT, MAX_SWAP_CANDIDATES, UNDO_WINDOW_MS } from "@animichi/contract";

/** The default zoom when the map focuses one Point. */
export const POINT_FOCUS_ZOOM = 16;

/** Fraction of the longitude/latitude span padded around a bounds fit. */
export const BOUNDS_PADDING_RATIO = 0.08;

/** The smallest half-span (degrees) a degenerate one-Point bounds may use. */
export const MIN_BOUNDS_HALF_SPAN_DEGREES = 0.002;

/** The Bangumi hue spreads across the full color circle, in degrees. */
export const HUE_CIRCLE_DEGREES = 360;

/** A large positive integer multiplier for the deterministic hue hash. */
export const HUE_HASH_MULTIPLIER = 31;

/** Keyboard step of the compare slider, in percent. */
export const SLIDER_KEY_STEP_PERCENT = 5;

/** Keyboard step of the compare slider with Shift held, in percent. */
export const SLIDER_SHIFT_STEP_PERCENT = 15;

/** The minimum hit size of the compare slider handle, in CSS pixels. */
export const SLIDER_HANDLE_HIT_PX = 44;

/** The compare slider spans this percentage range end to end. */
export const SLIDER_MAX_PERCENT = 100;
