/**
 * The over-shoulder Senbon Torii (千本鳥居) tunnel geometry: a deterministic
 * perspective row of vermilion gates receding over the walker's road, drawn
 * in authentic Fushimi Inari proportions — the kasagi's upward sori curve at
 * the ends, the gakuzuka center tablet, the nuki tie beam — with every
 * column standing firmly on the road's own perspective line, never floating.
 * Inline vector SVG only — zero raster downloads, zero layout shift; colors
 * resolve through CSS custom properties so the dark token layer flips the
 * whole tunnel in the same frame.
 */

import { TORII_GATE_COUNT } from "./constants";

/** One torii frame: depth fraction (1 = nearest over the shoulder) and mist. */
export interface ToriiGateFrame {
  readonly index: number;
  /** Depth fraction: 1 nearest, decaying toward the horizon with the index. */
  readonly depth: number;
  /** Atmospheric depth, 0 (nearest vermilion) toward MIST_MIX_MAX at the horizon. */
  readonly mistMix: number;
}

export const TUNNEL_VIEWBOX_WIDTH = 375;
export const TUNNEL_VIEWBOX_HEIGHT = 667;
const TUNNEL_CENTER_X = TUNNEL_VIEWBOX_WIDTH / 2;
const HORIZON_Y = 268;
const ROAD_BOTTOM_Y = TUNNEL_VIEWBOX_HEIGHT;
const ROAD_BOTTOM_HALF_WIDTH = 165;
const DEPTH_DECAY_RATIO = 0.76;
const NEAREST_GATE_WIDTH = 356;
const GATE_HEIGHT_RATIO = 0.78;
const NEAREST_MIST_MIX = 0;
const MIST_MIX_DEPTH_STEP = 0.075;
const MIST_MIX_MAX = 0.7;
const COLUMN_SPAN_RATIO = 0.82;
const COLUMN_WIDTH_RATIO = 0.06;
const COLUMN_TOP_RATIO = 0.16;
const KASAGI_WIDTH_RATIO = 1.04;
const KASAGI_THICK_RATIO = 0.052;
const KASAGI_SORI_RATIO = 0.028;
const SHIMAKI_WIDTH_RATIO = 0.88;
const SHIMAKI_THICK_RATIO = 0.038;
const SHIMAKI_DROP_RATIO = 0.085;
const GAKUZUKA_WIDTH_RATIO = 0.07;
const NUKI_WIDTH_RATIO = 0.9;
const NUKI_THICK_RATIO = 0.034;
const NUKI_DROP_RATIO = 0.18;

/** The deterministic frame list, nearest over-the-shoulder gate first. */
export function toriiGateFrames(count: number = TORII_GATE_COUNT): readonly ToriiGateFrame[] {
  const frames: ToriiGateFrame[] = [];
  for (let index = 0; index < count; index += 1) frames.push(frameAt(index));
  return frames;
}

function frameAt(index: number): ToriiGateFrame {
  const depth = Number((DEPTH_DECAY_RATIO ** index).toFixed(4));
  const mistMix = Math.min(MIST_MIX_MAX, Number((NEAREST_MIST_MIX + MIST_MIX_DEPTH_STEP * index).toFixed(3)));
  return { index, depth, mistMix };
}

export interface ToriiRect {
  readonly kind: "rect";
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ToriiPath {
  readonly kind: "path";
  readonly d: string;
}

export type ToriiShape = ToriiRect | ToriiPath;

interface GateMetrics {
  readonly width: number;
  readonly baseY: number;
  readonly height: number;
}

/* Linear perspective: the gate's base line sits exactly on the road depth
 * the fraction names, so columns never float — they stand where the road's
 * perspective lines cross that depth. */
function gateMetrics(depth: number): GateMetrics {
  const width = Math.round(NEAREST_GATE_WIDTH * depth);
  /* Vertical convergence compresses hyperbolically — equal physical
   * gate spacing reads smaller with depth, the signature rhythm of the
   * thousand-gate colonnade receding into the mountain. */
  const baseY = Math.round(HORIZON_Y + (ROAD_BOTTOM_Y - HORIZON_Y) * depth ** 1.3);
  const height = Math.round(width * GATE_HEIGHT_RATIO);
  return { width, baseY, height };
}

function rect(x: number, y: number, width: number, height: number): ToriiRect {
  return { kind: "rect", x: round2(x), y: round2(y), width: round2(width), height: round2(height) };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/* The kasagi carries the sori — the gentle upward lift at both ends that
 * makes a vermilion Inari gate read as a gate rather than a goalpost: the
 * beam's underside is one smooth quadratic, its top edge another. */
function kasagiPath(left: number, top: number, width: number, thick: number, sori: number): ToriiPath {
  const points = kasagiPoints(left, top, width, thick, sori);
  return { kind: "path", d: points.join(" ") + " Z" };
}

/* The sori curve: underside arcs up at both ends through one quadratic, the
 * top edge through a shallower one — the gentle lift that makes the lintel
 * read as a shrine kasagi rather than a straight bar. */
function xy(x: number, y: number): string {
  return `${String(round2(x))} ${String(round2(y))}`;
}

function kasagiPoints(left: number, top: number, width: number, thick: number, sori: number): readonly string[] {
  const right = left + width;
  const mid = left + width / 2;
  const low = top + thick + sori;
  const high = top + sori - thick * 0.2;
  const underside = `Q ${xy(mid, top + thick - sori * 0.4)} ${xy(right, low)}`;
  const crown = `Q ${xy(mid, top - sori * 0.5)} ${xy(left, high)}`;
  return [`M ${xy(left, low)}`, underside, `L ${xy(right, high)}`, crown];
}

/** One vermilion torii gate in authentic proportions: two columns standing
 * on the road, the curved kasagi with the shimaki beneath it, the centered
 * gakuzuka tablet between them, and the nuki tie passing through. */
export function toriiGateShapes(frame: ToriiGateFrame): readonly ToriiShape[] {
  const metrics = gateMetrics(frame.depth);
  const left = TUNNEL_CENTER_X - metrics.width / 2;
  const top = metrics.baseY - metrics.height;
  const beams = [kasagiOf(left, top, metrics), shimakiOf(left, top, metrics), nukiOf(left, top, metrics)];
  return [...columnRects(left, top, metrics), ...beams.slice(0, 1), gakuzukaOf(left, top, metrics), ...beams.slice(1)];
}

function columnRects(left: number, top: number, metrics: GateMetrics): readonly ToriiRect[] {
  const span = metrics.width * COLUMN_SPAN_RATIO;
  const columnWidth = Math.max(2, metrics.width * COLUMN_WIDTH_RATIO);
  const columnTop = top + metrics.height * COLUMN_TOP_RATIO;
  const height = metrics.baseY - columnTop;
  const centerX = left + metrics.width / 2;
  return [rect(centerX - span / 2 - columnWidth / 2, columnTop, columnWidth, height), rect(centerX + span / 2 - columnWidth / 2, columnTop, columnWidth, height)];
}

function kasagiOf(left: number, top: number, metrics: GateMetrics): ToriiPath {
  const width = metrics.width * KASAGI_WIDTH_RATIO;
  const thick = Math.max(2, metrics.height * KASAGI_THICK_RATIO);
  const sori = Math.max(1.5, metrics.width * KASAGI_SORI_RATIO);
  return kasagiPath(left + metrics.width / 2 - width / 2, top, width, thick, sori);
}

function shimakiOf(left: number, top: number, metrics: GateMetrics): ToriiRect {
  const width = metrics.width * SHIMAKI_WIDTH_RATIO;
  const thick = Math.max(1.5, metrics.height * SHIMAKI_THICK_RATIO);
  return rect(left + metrics.width / 2 - width / 2, top + metrics.height * SHIMAKI_DROP_RATIO, width, thick);
}

function gakuzukaOf(left: number, top: number, metrics: GateMetrics): ToriiRect {
  const width = Math.max(1.5, metrics.width * GAKUZUKA_WIDTH_RATIO);
  const shimakiY = top + metrics.height * SHIMAKI_DROP_RATIO;
  const thick = Math.max(1, shimakiY - top);
  return rect(left + metrics.width / 2 - width / 2, top + 1, width, thick);
}

function nukiOf(left: number, top: number, metrics: GateMetrics): ToriiRect {
  const width = metrics.width * NUKI_WIDTH_RATIO;
  const thick = Math.max(1.5, metrics.height * NUKI_THICK_RATIO);
  return rect(left + metrics.width / 2 - width / 2, top + metrics.height * NUKI_DROP_RATIO, width, thick);
}

/** The road the tunnel recedes over: a trapezoid grounded at the bottom
 * corners of the frame, narrowing to the vanishing point — the continuous
 * ground every column stands on. */
export function tunnelRoadPoints(): string {
  const horizonHalf = Math.round(ROAD_BOTTOM_HALF_WIDTH * 0.06);
  const left = xy(TUNNEL_CENTER_X - horizonHalf, HORIZON_Y).replace(" ", ",");
  const right = xy(TUNNEL_CENTER_X + horizonHalf, HORIZON_Y).replace(" ", ",");
  return `0,${String(ROAD_BOTTOM_Y)} ${left} ${right} ${String(TUNNEL_VIEWBOX_WIDTH)},${String(ROAD_BOTTOM_Y)}`;
}

/** The depth-mixed vermilion class of one gate: the mist steps are fixed
 * increments of MIST_MIX_DEPTH_STEP, so each level is one stylesheet rule —
 * zero color-mix string building in the JS graph. */
export function toriiMistClass(mistMix: number): string {
  return `walk-gate-mist-${String(Math.round(mistMix / MIST_MIX_DEPTH_STEP))}`;
}
