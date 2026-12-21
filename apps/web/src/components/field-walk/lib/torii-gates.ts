/**
 * The over-shoulder Senbon Torii (千本鳥居) tunnel geometry: a deterministic
 * perspective row of vermilion gates receding over the walker's shoulder.
 * Inline vector SVG only — zero raster downloads, zero layout shift; colors
 * resolve through CSS custom properties so the dark token layer flips the
 * whole tunnel in the same frame.
 */

import { TORII_GATE_COUNT } from "./constants";

/** One torii frame: scale, rise above the road, and atmospheric opacity. */
export interface ToriiGateFrame {
  readonly index: number;
  readonly scale: number;
  readonly translateY: number;
  /** Atmospheric depth, 0 (nearest vermilion) to ~0.72 (horizon mist). */
  readonly mistMix: number;
}

export const TUNNEL_VIEWBOX_WIDTH = 375;
export const TUNNEL_VIEWBOX_HEIGHT = 667;
const NEAREST_SCALE = 1.06;
const SCALE_DECAY_RATIO = 0.72;
const GATE_BASE_Y = 620;
const HORIZON_CONVERGENCE_RATIO = 0.44;
/* Depth reads through color, not transparency: a solid-opaque gate fades
 * toward the washi mist by depth, so layered gates never wash each other
 * out — the near colonnade stays deep vermilion like the real tunnel. */
const NEAREST_MIST_MIX = 0;
const MIST_MIX_DEPTH_STEP = 0.07;
const MIST_MIX_MAX = 0.72;
/* Columns stand at 82% of the gate width, center to center: the real
 * Inari proportion — the kasagi overhangs them by ~9% on each side. */
const COLUMN_EDGE_RATIO = 0.82;
const COLUMN_WIDTH_RATIO = 0.052;
const LINEL_WIDTH_RATIO = 1.04;
const LINEL_HEIGHT_RATIO = 0.048;
const KASUKA_WIDTH_RATIO = 0.82;
const KASUKA_HEIGHT_RATIO = 0.036;
const INNER_LINEL_Y_RATIO = 0.18;
const INNER_LINEL_WIDTH_RATIO = 0.72;
const INNER_LINEL_HEIGHT_RATIO = 0.03;
const ROAD_HALF_BOTTOM_RATIO = 0.42;
const ROAD_HALF_HORIZON_RATIO = 0.05;
const ROAD_TOP_Y_RATIO = 0.44;

/** The deterministic frame list, nearest over-the-shoulder gate first. */
export function toriiGateFrames(count: number = TORII_GATE_COUNT): readonly ToriiGateFrame[] {
  const frames: ToriiGateFrame[] = [];
  for (let index = 0; index < count; index += 1) frames.push(frameAt(index));
  return frames;
}

function frameAt(index: number): ToriiGateFrame {
  const scale = NEAREST_SCALE * SCALE_DECAY_RATIO ** index;
  /* Receding gates converge on the horizon: the base line rises as the gate
   * shrinks, exactly like the road trapezoid narrows — the tunnel depth is
   * the classic vermilion colonnade of Fushimi Inari, not a stacked row. */
  const translateY = Math.round((1 - scale) * HORIZON_CONVERGENCE_RATIO * GATE_BASE_Y);
  const mistMix = Math.min(MIST_MIX_MAX, Number((NEAREST_MIST_MIX + MIST_MIX_DEPTH_STEP * index).toFixed(3)));
  return { index, scale, translateY, mistMix };
}

interface ToriiBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** One vermilion torii gate: two columns, the double kasuka lintel pair and
 * the inner nuki tie — the smallest readable silhouette of the shrine row. */
export function toriiGateShapes(frame: ToriiGateFrame): readonly ToriiBox[] {
  const base = gateBaseRect(frame);
  return [
    columnRect(base, -1),
    columnRect(base, 1),
    lintelRect(base),
    kasukaRect(base),
    nukiRect(base),
  ];
}

function gateBaseRect(frame: ToriiGateFrame): ToriiBox {
  const width = Math.round((TUNNEL_VIEWBOX_WIDTH / 2) * frame.scale);
  const height = Math.round(120 * frame.scale);
  const x = Math.round(TUNNEL_VIEWBOX_WIDTH / 2 - width / 2);
  /* The base (bottom of the columns) sits on the rising colonnade line:
   * near gates at GATE_BASE_Y, far ones at the horizon. */
  const y = Math.round(GATE_BASE_Y - frame.translateY - height);
  return { x, y, width, height };
}

function columnRect(base: ToriiBox, side: -1 | 1): ToriiBox {
  /* Columns stand inside the lintel span — the nuki ties them, the kasagi
   * overhangs them: the silhouette of every Inari gate. */
  const span = base.width * COLUMN_EDGE_RATIO;
  const columnWidth = Math.max(2, Math.round(base.width * COLUMN_WIDTH_RATIO));
  const center = base.x + base.width / 2;
  const x = side === -1 ? center - span / 2 : center + span / 2 - columnWidth;
  return { x: Math.round(x), y: base.y + Math.round(base.height * 0.16), width: columnWidth, height: Math.round(base.height * 0.84) };
}

function lintelRect(base: ToriiBox): ToriiBox {
  const width = Math.round(base.width * LINEL_WIDTH_RATIO);
  return { x: Math.round(base.x + base.width / 2 - width / 2), y: base.y, width, height: Math.max(2, Math.round(base.height * LINEL_HEIGHT_RATIO)) };
}

function kasukaRect(base: ToriiBox): ToriiBox {
  const width = Math.round(base.width * KASUKA_WIDTH_RATIO);
  return { x: Math.round(base.x + base.width / 2 - width / 2), y: base.y + Math.round(base.height * 0.1), width, height: Math.max(1, Math.round(base.height * KASUKA_HEIGHT_RATIO)) };
}

function nukiRect(base: ToriiBox): ToriiBox {
  const width = Math.round(base.width * INNER_LINEL_WIDTH_RATIO);
  const y = base.y + Math.round(base.height * INNER_LINEL_Y_RATIO);
  return { x: Math.round(base.x + base.width / 2 - width / 2), y, width, height: Math.max(1, Math.round(base.height * INNER_LINEL_HEIGHT_RATIO)) };
}

/** The depth-mixed vermilion of one gate: washi mist creeps in with depth. */
export function toriiMistFill(mistMix: number): string {
  return `color-mix(in oklch, var(--v4-accent) ${String(Math.round((1 - mistMix) * 100))}%, var(--v4-bg))`;
}

/** The road the tunnel recedes over: a trapezoid wide at the shoulder, narrow at the horizon. */
export function tunnelRoadPoints(): string {
  const center = TUNNEL_VIEWBOX_WIDTH / 2;
  const bottomHalf = TUNNEL_VIEWBOX_WIDTH * ROAD_HALF_BOTTOM_RATIO;
  const horizonHalf = TUNNEL_VIEWBOX_WIDTH * ROAD_HALF_HORIZON_RATIO;
  const horizonY = TUNNEL_VIEWBOX_HEIGHT * ROAD_TOP_Y_RATIO;
  return `${String(center - bottomHalf)},${String(TUNNEL_VIEWBOX_HEIGHT)} ${String(center - horizonHalf)},${String(horizonY)} ${String(center + horizonHalf)},${String(horizonY)} ${String(center + bottomHalf)},${String(TUNNEL_VIEWBOX_HEIGHT)}`;
}
