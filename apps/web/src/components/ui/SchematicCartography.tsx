/**
 * `SchematicCartography` — the shared warm Kyoto Washi schematic map used by
 * both the live MapLibre fallback (`PointMapCanvas`), the mobile inline map
 * preview (`InlineMapPreview`) and the saved-route static fallback
 * (`SavedRouteTimetableView`). One cartography family: parks, a river bend,
 * warm arterial roads and dashed rail lines — never a blank stub SVG.
 *
 * No hardcoded city names anywhere: the schematic stands in for ANY route,
 * so printed Uji street labels would lie for a Tokyo or Kyushu itinerary.
 * The outer viewBox follows the pane's measured aspect ratio (fallback
 * 1000×600 where ResizeObserver is unavailable, e.g. jsdom) and
 * `preserveAspectRatio` stays `xMidYMid meet`, so vector geometry NEVER
 * distorts. The decorative washes ride a nested `slice` layer that crops
 * instead of stretching, and the numbered pins are SVG circles on the same
 * normalized projection as the route polyline — pins can never drift off
 * their path endpoints, whatever the pane aspect.
 */

import { useEffect, useRef, useState } from "react";

export type SchematicMapMarker = Readonly<{
  x: number;
  y: number;
  label: string;
}>;

export type SchematicCartographyProps = Readonly<{
  markers: readonly SchematicMapMarker[];
  /** 0-based index of the active pin; -1 means none is highlighted. */
  activeIndex?: number;
  className?: string;
}>;

const VIEWBOX_HEIGHT = 600;
const FALLBACK_WIDTH = 1000;
const PIN_RADIUS = 26;
const PIN_FONT_SINGLE = 32;
const PIN_FONT_RUN = 20;

function pinFontSize(label: string): number {
  return label.length <= 1 ? PIN_FONT_SINGLE : PIN_FONT_RUN;
}

function paneWidthOf(entry: ResizeObserverEntry | undefined): number | undefined {
  const box = entry?.contentRect;
  if (box === undefined || box.width <= 0 || box.height <= 0) return undefined;
  return (box.width / box.height) * VIEWBOX_HEIGHT;
}

function observePaneWidth(el: SVGSVGElement, setWidth: (width: number) => void): () => void {
  const observer = new ResizeObserver((entries) => {
    const measured = paneWidthOf(entries[0]);
    if (measured !== undefined) setWidth(measured);
  });
  observer.observe(el);
  return () => { observer.disconnect(); };
}

/* The pane aspect arrives after mount (ResizeObserver); before that — and in
 * every CSS-less shell — the 1000×600 fallback keeps geometry sane. The
 * observer disconnects with the component; nothing leaks past unmount. */
function usePaneWidth(ref: Readonly<{ current: SVGSVGElement | null }>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (el === null || typeof ResizeObserver === "undefined") return undefined;
    return observePaneWidth(el, setWidth);
  }, [ref]);
  return width;
}

function viewWidthOf(measured: number): number {
  return measured > 0 ? measured : FALLBACK_WIDTH;
}

function routePathOf(markers: readonly SchematicMapMarker[], width: number): string {
  if (markers.length < 2) return "";
  return markers.map((marker, index) => `${index === 0 ? "M" : "L"} ${String(Math.round(marker.x * width))} ${String(Math.round(marker.y * VIEWBOX_HEIGHT))}`).join(" ");
}

function pinPaintOf(active: boolean): Readonly<{ fill: string; ink: string; stroke: string }> {
  return {
    fill: active ? "var(--color-accent)" : "var(--color-surface)",
    ink: active ? "var(--color-on-inari)" : "var(--color-ink)",
    stroke: active ? "var(--color-surface)" : "var(--color-ink)",
  };
}

function PinLabel({ cx, cy, label, ink }: Readonly<{ cx: number; cy: number; label: string; ink: string }>) {
  return <text x={cx} y={cy + pinFontSize(label) * 0.35} textAnchor="middle" fontSize={pinFontSize(label)} fontWeight="700" fill={ink}>{label}</text>;
}

function SchematicPin({ marker, width, active }: Readonly<{ marker: SchematicMapMarker; width: number; active: boolean }>) {
  const cx = Math.round(marker.x * width);
  const cy = Math.round(marker.y * VIEWBOX_HEIGHT);
  const paint = pinPaintOf(active);
  return (
    <g data-schematic-pin={marker.label}>
      <circle cx={cx} cy={cy} r={PIN_RADIUS} fill={paint.fill} stroke={paint.stroke} strokeWidth="4" /><PinLabel cx={cx} cy={cy} label={marker.label} ink={paint.ink} />
    </g>
  );
}

function Ground() {
  return (
    <>
      <rect width="1000" height="600" fill="var(--color-surface-subtle)" />
      <path d="M 720 24 Q 930 40 996 180 L 956 316 Q 812 264 706 322 Z" fill="var(--color-positive-soft)" />
      <path d="M 24 368 Q 176 300 322 372 L 292 512 Q 154 478 6 520 Z" fill="var(--color-positive-soft)" />
    </>
  );
}

function Water() {
  return (
    <>
      <path d="M -20 90 Q 238 190 454 304 T 1020 512" fill="none" stroke="var(--color-info-soft)" strokeWidth="78" strokeLinecap="round" />
      <path d="M -20 90 Q 238 190 454 304 T 1020 512" fill="none" stroke="var(--color-info)" strokeOpacity="0.22" strokeWidth="46" strokeLinecap="round" />
      <path d="M 382 0 Q 468 110 590 164 T 832 300" fill="none" stroke="var(--color-info-soft)" strokeWidth="26" />
    </>
  );
}

function Streets() {
  return (
    <>
      <path d="M 140 0 L 286 600 M 620 0 L 748 600 M 0 198 L 1000 172 M 0 468 L 1000 426 M 0 322 L 1000 348" fill="none" stroke="var(--color-surface)" strokeWidth="9" strokeLinecap="round" />
      <path d="M 48 280 L 360 88 L 560 180 M 512 452 L 808 372 L 990 210" fill="none" stroke="var(--color-surface)" strokeWidth="6" strokeLinecap="round" />
      <path d="M 0 198 L 1000 172" fill="none" stroke="var(--color-warning-soft)" strokeWidth="10" strokeLinecap="round" />
      <path d="M 140 0 L 286 600" fill="none" stroke="var(--color-warning-soft)" strokeWidth="8" strokeLinecap="round" />
    </>
  );
}

function Rail() {
  return (
    <>
      <path d="M 84 0 L 210 600" fill="none" stroke="var(--color-text-secondary)" strokeOpacity="0.5" strokeWidth="3.5" strokeDasharray="11 7" />
      <path d="M 876 0 Q 792 246 690 600" fill="none" stroke="var(--color-text-secondary)" strokeOpacity="0.45" strokeWidth="3.5" strokeDasharray="11 7" />
      <circle cx="218" cy="286" r="7" fill="var(--color-surface)" stroke="var(--color-text-secondary)" strokeWidth="2.5" />
      <circle cx="782" cy="330" r="7" fill="var(--color-surface)" stroke="var(--color-text-secondary)" strokeWidth="2.5" />
    </>
  );
}

function CartographyDecor() {
  return <><Ground /><Water /><Streets /><Rail /></>;
}

function DecorLayer({ width }: Readonly<{ width: number }>) {
  return (
    <svg x={0} y={0} width={Math.round(width)} height={VIEWBOX_HEIGHT} viewBox={`0 0 ${String(FALLBACK_WIDTH)} ${String(VIEWBOX_HEIGHT)}`} preserveAspectRatio="xMidYMid slice">
      <CartographyDecor />
    </svg>
  );
}

function RouteLayer({ markers, width, activeIndex }: Readonly<{ markers: readonly SchematicMapMarker[]; width: number; activeIndex: number }>) {
  const route = routePathOf(markers, width);
  return (
    <>
      {route === "" ? null : <path d={route} fill="none" stroke="var(--color-accent)" strokeWidth="5" strokeDasharray="12 8" strokeLinecap="round" />}
      {markers.map((marker, index) => <SchematicPin key={marker.label} marker={marker} width={width} active={index === activeIndex} />)}
    </>
  );
}

export function SchematicCartography({ markers, activeIndex = -1, className = "absolute inset-0 size-full" }: SchematicCartographyProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const width = viewWidthOf(usePaneWidth(svgRef));
  return (
    <svg ref={svgRef} aria-hidden="true" data-schematic-map="kyoto-washi" viewBox={`0 0 ${String(Math.round(width))} ${String(VIEWBOX_HEIGHT)}`} preserveAspectRatio="xMidYMid meet" className={className}>
      <DecorLayer width={width} /><RouteLayer markers={markers} width={width} activeIndex={activeIndex} />
    </svg>
  );
}
