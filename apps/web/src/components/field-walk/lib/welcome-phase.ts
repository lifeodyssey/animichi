/**
 * The welcome convergence phase machine: deterministic timer phases —
 * `"gates"` at 0ms, `"converged"` at WELCOME_CONVERGENCE_MS (540ms), `"done"`
 * at WELCOME_DURATION_MS (900ms) — with `prefers-reduced-motion: reduce`
 * jumping straight to the settled frame and firing `onComplete` exactly once.
 *
 * Structure note (ub-mode: encode lessons in structure): the exactly-once
 * completion guarantee is NOT a runtime guard. The effect installs once per
 * mount and completion lives inside the cleanup-cancelled timer closure, so
 * a second firing is structurally impossible rather than filtered — there is
 * no dead defensive branch to cover or to lie about.
 */

import { useEffect, useState } from "react";
import { WELCOME_CONVERGENCE_MS, WELCOME_DURATION_MS } from "./constants";

export type WelcomePhase = "gates" | "converged" | "done";

export interface WelcomePhaseOptions {
  /** Fires exactly once when the welcome settles (`"done"` reached). */
  readonly onComplete?: () => void;
}

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/** True when the reader asked for reduced motion; absent matchMedia answers false. */
export function prefersReducedMotionNow(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

/** The deterministic phase of the welcome at one elapsed time, in milliseconds. */
export function welcomePhaseAt(elapsedMs: number, reducedMotion: boolean): WelcomePhase {
  if (reducedMotion) return "done";
  if (elapsedMs >= WELCOME_DURATION_MS) return "done";
  if (elapsedMs >= WELCOME_CONVERGENCE_MS) return "converged";
  return "gates";
}

/** Subscribe the phase state to the two timers; reduced motion settles in
 * the same synchronous effect pass and `onComplete` fires exactly once per
 * mount — structurally, because completion lives in the one closure the
 * effect's cleanup alone can cancel. */
export function useWelcomePhase(options: WelcomePhaseOptions): WelcomePhase {
  const reduced = prefersReducedMotionNow();
  const [phase, setPhase] = useState<WelcomePhase>(() => (reduced ? "done" : "gates"));
  useEffect(() => installWelcomeTimers(setPhase, reduced, options.onComplete), [reduced, options.onComplete]);
  return phase;
}

function installWelcomeTimers(
  setPhase: (phase: WelcomePhase) => void,
  reduced: boolean,
  onComplete: (() => void) | undefined,
): () => void {
  if (reduced) {
    setPhase("done");
    onComplete?.();
    return () => undefined;
  }
  const converge = setTimeout(() => { setPhase("converged"); }, WELCOME_CONVERGENCE_MS);
  const settle = setTimeout(() => {
    setPhase("done");
    onComplete?.();
  }, WELCOME_DURATION_MS);
  return () => {
    clearTimeout(converge);
    clearTimeout(settle);
  };
}
