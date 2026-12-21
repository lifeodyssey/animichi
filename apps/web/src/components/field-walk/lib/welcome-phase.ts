/**
 * The welcome convergence phase machine: deterministic timer phases —
 * `"gates"` at 0ms, `"converged"` at WELCOME_CONVERGENCE_MS (540ms), `"done"`
 * at WELCOME_DURATION_MS (900ms) — with `prefers-reduced-motion: reduce`
 * jumping straight to the settled frame and `onComplete` firing exactly once.
 *
 * Exactly-once is structural (B3): the completion callback lives in a
 * `latestRef` — never in effect deps, so a fresh inline parent closure can
 * never restart the timers — and a `completedRef` survives StrictMode's
 * double effect pass, so the reduced-motion settle fires once per mount.
 *
 * SSR/hydration safety (B4): the initial state is always `"gates"` on server
 * and client alike; `prefers-reduced-motion` is only evaluated inside the
 * effect, so the first client render byte-matches the server render.
 */

import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { WELCOME_CONVERGENCE_MS, WELCOME_DURATION_MS } from "./constants";

export type WelcomePhase = "gates" | "converged" | "done";

export interface WelcomePhaseOptions {
  /** Fires exactly once when the welcome settles (`"done"` reached). */
  readonly onComplete?: () => void;
  /** Pin one static phase (splash hosts, stories): no timers, no completion. */
  readonly pinnedPhase?: WelcomePhase;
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

function fireCompleteOnce(completedRef: RefObject<boolean>, latestRef: RefObject<(() => void) | undefined>): void {
  if (completedRef.current) return;
  completedRef.current = true;
  latestRef.current?.();
}

function reducedMotionSettle(setPhase: (phase: WelcomePhase) => void, completedRef: RefObject<boolean>, latestRef: RefObject<(() => void) | undefined>): () => void {
  setPhase("done");
  fireCompleteOnce(completedRef, latestRef);
  return () => undefined;
}

function installWelcomeTimers(
  setPhase: (phase: WelcomePhase) => void,
  completedRef: RefObject<boolean>,
  latestRef: RefObject<(() => void) | undefined>,
): () => void {
  if (prefersReducedMotionNow()) return reducedMotionSettle(setPhase, completedRef, latestRef);
  const converge = setTimeout(() => { setPhase("converged"); }, WELCOME_CONVERGENCE_MS);
  const settle = setTimeout(() => { setPhase("done"); fireCompleteOnce(completedRef, latestRef); }, WELCOME_DURATION_MS);
  return () => { clearTimeout(converge); clearTimeout(settle); };
}

/** Subscribe the phase state to the two timers — or hold the pinned phase
 * statically. The effect depends only on the pin, so neither an inline
 * callback identity nor StrictMode can ever restart the clock. */
function pinOrTime(pinned: WelcomePhase | undefined, setPhase: (phase: WelcomePhase) => void, completedRef: RefObject<boolean>, latestRef: RefObject<(() => void) | undefined>): () => void {
  if (pinned === undefined) return installWelcomeTimers(setPhase, completedRef, latestRef);
  setPhase(pinned);
  return () => undefined;
}

export function useWelcomePhase(options: WelcomePhaseOptions): WelcomePhase {
  const [phase, setPhase] = useState<WelcomePhase>(options.pinnedPhase ?? "gates");
  const completedRef = useRef(false);
  const latestRef = useRef(options.onComplete);
  latestRef.current = options.onComplete;
  useEffect(() => pinOrTime(options.pinnedPhase, setPhase, completedRef, latestRef), [options.pinnedPhase]);
  return phase;
}
