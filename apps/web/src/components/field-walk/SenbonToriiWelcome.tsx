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
import "./walk-frame.css";
import type { WalkLocale } from "./lib/walk-copy";
import { walkCopy } from "./lib/walk-copy";
import type { WelcomeFrameCopy } from "./lib/welcome-frame";
import { WelcomeFrame } from "./lib/welcome-frame";
import { useWelcomePhase } from "./lib/welcome-phase";

export interface SenbonToriiWelcomeProps {
  readonly locale?: WalkLocale;
  /** Fires exactly once when the welcome settles at 900ms (instantly under reduced motion). */
  readonly onComplete?: () => void;
  readonly className?: string;
}

/** The lockup copy in one locale — proper nouns fixed in Japanese, marked at render. */
export function welcomeFrameCopy(locale: WalkLocale): WelcomeFrameCopy {
  return {
    wordmark: walkCopy("wordmark", locale),
    wordmarkLatin: "Animichi",
    pilgrimageTitle: "聖地巡礼",
    tagline: walkCopy("welcomeTagline", locale),
    toriiAlt: walkCopy("toriiAlt", locale),
  };
}

/** The timed welcome: owns only the phase clock, rendering the pure frame. */
export function SenbonToriiWelcome({ locale = "ja", onComplete, className }: SenbonToriiWelcomeProps) {
  const phase = useWelcomePhase({ onComplete });
  const copy = useMemo(() => welcomeFrameCopy(locale), [locale]);
  return <WelcomeFrame phase={phase} copy={copy} className={className} />;
}
