/**
 * The static visual frame of the Senbon Torii welcome: the inline vector
 * over-shoulder 千本鳥居 tunnel — kasagi curves, center tablets, columns
 * standing on the road's own perspective — with the wordmark lockup resting
 * in the clear portal opening of the foreground gate inside a soft
 * washi/sumi mist halo, never overlapping a crossbeam. Rendered purely from
 * a phase — no timers live here. The timed component drives the same frame;
 * Storybook pins any phase directly; reduced-motion readers and SSR get the
 * settled frame with zero animation time.
 *
 * Colors reference the raw `--v4-*` custom properties directly (the
 * `--color-*` names are build-time-`inline` aliases that never exist at
 * runtime) so one markup serves light and dark — the dark token layer flips
 * the whole tunnel in the same frame, never a variant fork.
 */

import "../walk-frame.css";
import { toriiGateFrames, toriiGateShapes, toriiMistClass, tunnelRoadPoints, TUNNEL_VIEWBOX_HEIGHT, TUNNEL_VIEWBOX_WIDTH } from "./torii-gates";
import type { ToriiGateFrame, ToriiShape } from "./torii-gates";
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

function gateShapeNode(shape: ToriiShape, index: number) {
  if (shape.kind === "path") return <path key={index} d={shape.d} />;
  return <rect key={index} x={shape.x} y={shape.y} width={shape.width} height={shape.height} rx={1} />;
}

function TunnelGate({ frame }: Readonly<{ frame: ToriiGateFrame }>) {
  return <g className={toriiMistClass(frame.mistMix)} fill="currentColor">{toriiGateShapes(frame).map((shape, index) => gateShapeNode(shape, index))}</g>;
}

/* Farthest painted first, nearest over the shoulder painted last: the close
 * vermilion columns occlude the colonnade behind them, exactly like walking
 * the real Fushimi Inari path. */
function TunnelGates() {
  return [...toriiGateFrames()].reverse().map((frame) => <TunnelGate key={frame.index} frame={frame} />);
}

function ToriiTunnel({ alt }: Readonly<{ alt: string }>) {
  const viewBox = `0 0 ${String(TUNNEL_VIEWBOX_WIDTH)} ${String(TUNNEL_VIEWBOX_HEIGHT)}`;
  return (
    <svg viewBox={viewBox} role="img" aria-label={alt} className="walk-tunnel h-full w-full" preserveAspectRatio="xMidYMax meet">
      <polygon points={tunnelRoadPoints()} fill="var(--v4-surface-subtle)" opacity={0.55} />
      <TunnelGates />
    </svg>
  );
}

function WordmarkLockup({ copy }: Readonly<{ copy: WelcomeFrameCopy }>) {
  return (
    <div className="walk-lockup flex flex-col items-center gap-1.5">
      <span lang="ja" className="walk-wordmark">{copy.wordmark}</span>
      <span className="walk-wordmark-latin">{copy.wordmarkLatin}</span>
      <span lang="ja" className="walk-wordmark-seal">{copy.pilgrimageTitle}</span>
      <span lang="ja" className="walk-tagline">{copy.tagline}</span>
    </div>
  );
}

/* The frame fills its parent (the splash layer or the story canvas). The
 * lockup sits inside the portal opening of the foreground gate: the mist
 * halo behind it is a radial token-mixed wash that keeps the ink legible
 * over every part of the tunnel in both themes. */
export function WelcomeFrame({ phase, copy, className }: WelcomeFrameProps) {
  return (
    <div data-welcome-phase={phase} className={className === undefined ? "relative h-full w-full overflow-hidden bg-washi" : `relative h-full w-full overflow-hidden bg-washi ${className}`}>
      <div className="absolute inset-0"><ToriiTunnel alt={copy.toriiAlt} /></div>
      <div className="walk-portal-halo" aria-hidden="true" />
      <div className="walk-lockup-row"><WordmarkLockup copy={copy} /></div>
    </div>
  );
}
