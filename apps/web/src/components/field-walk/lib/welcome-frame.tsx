/**
 * The static visual frame of the Senbon Torii welcome: the inline vector
 * over-shoulder 千本鳥居 tunnel and the converged wordmark lockup, rendered
 * purely from a phase — no timers live here. The timed component drives the
 * same frame; Storybook pins any phase directly; reduced-motion readers and
 * SSR get the settled frame with zero animation time.
 *
 * Colors reference the raw `--v4-*` custom properties directly (the
 * `--color-*` names are build-time-`inline` aliases that never exist at
 * runtime) so one markup serves light and dark — the dark token
 * layer flips the whole tunnel in the same frame, never a variant fork.
 */

import { cn } from "../../../lib/utils";
import { toriiGateFrames, toriiGateShapes, toriiMistFill, tunnelRoadPoints, TUNNEL_VIEWBOX_HEIGHT, TUNNEL_VIEWBOX_WIDTH } from "./torii-gates";
import type { ToriiGateFrame } from "./torii-gates";
import type { WelcomePhase } from "./welcome-phase";

export interface WelcomeFrameCopy {
  readonly wordmark: string;
  readonly wordmarkLatin: string;
  readonly pilgrimageTitle: string;
  readonly tagline: string;
  readonly toriiAlt: string;
}

export interface WelcomeFrameProps {
  readonly phase: WelcomePhase;
  readonly copy: WelcomeFrameCopy;
  readonly className?: string;
}

function TunnelGate({ frame }: Readonly<{ frame: ToriiGateFrame }>) {
  return (
    <g>
      {toriiGateShapes(frame).map((shape, index) => (
        <rect key={index} x={shape.x} y={shape.y} width={shape.width} height={shape.height} rx={1} fill={toriiMistFill(frame.mistMix)} />
      ))}
    </g>
  );
}

function ToriiTunnel({ alt }: Readonly<{ alt: string }>) {
  return (
    <svg viewBox={`0 0 ${String(TUNNEL_VIEWBOX_WIDTH)} ${String(TUNNEL_VIEWBOX_HEIGHT)}`} role="img" aria-label={alt} className="walk-tunnel h-full w-full" preserveAspectRatio="xMidYMid slice">
      <polygon points={tunnelRoadPoints()} fill="var(--v4-surface-subtle)" />
      {/* Farthest painted first, nearest over the shoulder painted last:
       * the close vermilion columns occlude the colonnade behind them,
       * exactly like walking the real Fushimi Inari path. */}
      {[...toriiGateFrames()].reverse().map((frame) => <TunnelGate key={frame.index} frame={frame} />)}
    </svg>
  );
}

function WordmarkLockup({ copy }: Readonly<{ copy: WelcomeFrameCopy }>) {
  return (
    <div className="walk-lockup flex flex-col items-center gap-1.5">
      <span lang="ja" className="font-display text-4xl font-bold tracking-wide text-ink">{copy.wordmark}</span>
      <span className="text-caption font-medium uppercase tracking-[0.3em] text-inari">{copy.wordmarkLatin}</span>
      <span lang="ja" className="mt-2 inline-flex rounded-[4px] bg-hanko px-2.5 py-1 text-caption font-semibold text-on-inari">{copy.pilgrimageTitle}</span>
      <span lang="ja" className="mt-1 text-body text-ink-secondary">{copy.tagline}</span>
    </div>
  );
}

/* The frame fills its parent (the splash layer or the story canvas): the
 * tunnel sits behind the lockup, and the hairline mist at the horizon is a
 * token-mixed wash, never a hardcoded color. */
export function WelcomeFrame({ phase, copy, className }: WelcomeFrameProps) {
  return (
    <div data-welcome-phase={phase} className={cn("relative h-full w-full overflow-hidden bg-washi", className)}>
      <div className="absolute inset-0"><ToriiTunnel alt={copy.toriiAlt} /></div>
      <div className="absolute inset-x-0 bottom-0 h-2/5 bg-gradient-to-t from-washi to-transparent" aria-hidden="true" />
      <div className="absolute inset-0 flex items-center justify-center"><WordmarkLockup copy={copy} /></div>
    </div>
  );
}
