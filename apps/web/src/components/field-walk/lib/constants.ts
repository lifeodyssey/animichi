/**
 * Named constants of the field-walk composition — the owner-locked welcome
 * timing budget and the field posture's arrival radius. Every value carries
 * its unit in the name (ub-mode); a bare numeral never travels past here.
 */

/** Total duration of the welcome convergence, in milliseconds. */
export const WELCOME_DURATION_MS = 900;

/** The moment the torii gates finish converging, in milliseconds. */
export const WELCOME_CONVERGENCE_MS = 540;

/** Within this many meters of a Point the walker counts as having arrived. */
export const ARRIVAL_PROXIMITY_METERS = 100;

/** Number of torii gate frames composing the over-shoulder tunnel. */
export const TORII_GATE_COUNT = 10;
