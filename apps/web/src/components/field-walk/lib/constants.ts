/**
 * Named constants of the field-walk composition — the owner-locked welcome
 * timing budget and the field posture's arrival radius. Every value carries
 * its unit in the name (ub-mode); a bare numeral never travels past here.
 */

/** Total duration of the welcome convergence, in milliseconds. */
export const WELCOME_DURATION_MS = 900;

/** The moment the torii gates finish converging, in milliseconds. */
export const WELCOME_CONVERGENCE_MS = 540;

/** The wordmark settle tail after the convergence, in milliseconds. */
export const WELCOME_SETTLE_MS = 360;

/** Reduced-motion readers get the settled frame with zero animation time. */
export const REDUCED_MOTION_DURATION_MS = 0;

/** Within this many meters of a Point the walker counts as having arrived. */
export const ARRIVAL_PROXIMITY_METERS = 100;

/** Number of torii gate frames composing the over-shoulder tunnel. */
export const TORII_GATE_COUNT = 10;

/** The smallest tap target the field mode renders, in CSS pixels. */
export const WALK_TAP_TARGET_PX = 44;
