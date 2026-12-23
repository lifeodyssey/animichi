/**
 * `SchematicCartography` — the shared warm Kyoto Washi schematic map used by
 * both the live MapLibre fallback (`PointMapCanvas`), the mobile inline map
 * preview (`InlineMapPreview`) and the saved-route static fallback
 * (`SavedRouteTimetableView`). One cartography family: parks, the Uji River,
 * warm arterial roads, dashed Keihan/JR rail lines, station nodes and
 * white-halo Japanese labels — never a blank stub SVG.
 */

export type SchematicMapMarker = Readonly<{
  x: number;
  y: number;
  label: string;
}>;

export type SchematicCartographyProps = Readonly<{
  markers: readonly SchematicMapMarker[];
  /** Label size in SVG user units; the compact mobile preview scales it up so
   * Japanese names stay legible at 360×112. */
  labelSize?: number;
  className?: string;
}>;

function routePathOf(markers: readonly SchematicMapMarker[]): string {
  if (markers.length < 2) return "";
  return markers.map((marker, index) => `${index === 0 ? "M" : "L"} ${String(Math.round(marker.x * 1000))} ${String(Math.round(marker.y * 600))}`).join(" ");
}

function MapLabel({ x, y, size, children }: Readonly<{ x: number; y: number; size: number; children: string }>) {
  return (
    <text x={x} y={y} className="fill-ink font-bold" style={{ fontSize: `${String(size)}px`, paintOrder: "stroke fill", stroke: "rgba(255,255,255,0.88)", strokeWidth: 3, strokeLinejoin: "round" }}>
      {children}
    </text>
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

const LABELS = [
  { x: 486, y: 322, text: "宇治川" },
  { x: 228, y: 264, text: "京阪宇治線" },
  { x: 706, y: 292, text: "JR奈良線" },
  { x: 112, y: 132, text: "宇治市役所" },
  { x: 706, y: 148, text: "大吉山" },
  { x: 310, y: 170, text: "宇治駅" },
] as const;

function Labels({ size }: Readonly<{ size: number }>) {
  return <>{LABELS.map((label) => <MapLabel key={label.text} x={label.x} y={label.y} size={size}>{label.text}</MapLabel>)}</>;
}

export function SchematicCartography({ markers, labelSize = 13, className = "absolute inset-0 size-full" }: SchematicCartographyProps) {
  const route = routePathOf(markers);
  return (
    <svg aria-hidden="true" data-schematic-map="kyoto-washi" viewBox="0 0 1000 600" preserveAspectRatio="none" className={className}>
      <Ground /><Water /><Streets /><Rail /><Labels size={labelSize} />
      {route === "" ? null : <path d={route} fill="none" stroke="var(--color-accent)" strokeWidth="5" strokeDasharray="12 8" strokeLinecap="round" />}
    </svg>
  );
}
