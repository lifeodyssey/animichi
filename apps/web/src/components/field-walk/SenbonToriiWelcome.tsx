/**
 * `SenbonToriiWelcome` — the mobile 0.9s over-shoulder Senbon Torii (千本鳥居)
 * logo convergence welcome. A deterministic phase machine drives the pure
 * visual frame: `"gates"` at 0ms, `"converged"` at 540ms when the tunnel has
 * walked through the viewer, `"done"` at 900ms with the crisp あにみち
 * wordmark settled — `onComplete` firing exactly once. Reduced-motion readers
 * receive the settled frame instantly, animation time exactly zero.
 *
 * The component is pure: no network, no storage, no routes. The host owns
 * placement and dismissal (the splash's own CSS contract); this owns only
 * the welcome's convergence inside whatever box it is given.
 */

import { useMemo } from "react";
import type { WelcomePhase } from "./lib/welcome-phase";
import "./walk-frame.css";
import type { WelcomeLocale } from "./lib/welcome-copy";
import { WELCOME_TAGLINE, WELCOME_WORDMARK, welcomeToriiAlt } from "./lib/welcome-copy";
import type { WelcomeFrameCopy } from "./lib/welcome-frame";
import { WelcomeFrame } from "./lib/welcome-frame";
import { useWelcomePhase } from "./lib/welcome-phase";

export interface SenbonToriiWelcomeProps {
  readonly locale?: WelcomeLocale;
  /** Fires exactly once when the welcome settles at 900ms (instantly under reduced motion). */
  readonly onComplete?: () => void;
  /** Pin one static frame — no timers, no completion. Hosts whose own
   * dismissal contract is shorter than the welcome clock (the splash) pin
   * `"converged"` so the crisp lockup is legible from frame zero instead of
   * being truncated mid-animation (B5). */
  readonly pinnedPhase?: WelcomePhase;
  readonly className?: string;
}

/** The lockup copy in one locale — proper nouns fixed in Japanese, marked at render. */
export function welcomeFrameCopy(locale: WelcomeLocale): WelcomeFrameCopy {
  return {
    wordmark: WELCOME_WORDMARK,
    wordmarkLatin: "Animichi",
    pilgrimageTitle: "聖地巡礼",
    tagline: WELCOME_TAGLINE,
    toriiAlt: welcomeToriiAlt(locale),
  };
}

/** The timed welcome: owns only the phase clock, rendering the pure frame. */
export function SenbonToriiWelcome({ locale = "ja", onComplete, pinnedPhase, className }: SenbonToriiWelcomeProps) {
  const phase = useWelcomePhase({ onComplete, pinnedPhase });
  const copy = useMemo(() => welcomeFrameCopy(locale), [locale]);
  return <WelcomeFrame phase={phase} copy={copy} className={className} />;
}
