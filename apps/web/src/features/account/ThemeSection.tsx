/**
 * `ThemeSection` — the zero-FOWT 3-theme switcher inside the in-place
 * Settings dialog, rebuilt to borderless iOS / Linear segmented controls
 * (FE-T4 de-slop pass 1): the seasonal palette row (`torii` / `sora` /
 * `shinryoku`) and the appearance row (`light` / `dark` / `system`) are each
 * ONE quiet recessed track with three segments — zero balloon outlines,
 * zero accent-bordered pills. The active segment is a small raised white
 * tile with a soft token shadow; the palette segments carry a tiny swatch
 * dot in their palette's own hue. Pure props only — the host owns the state
 * (`useThemeSwitcher`), this surface only renders it and reports the
 * visitor's choice.
 *
 * Zero layout shift by construction: both rows are a fixed three-column
 * grid whose widths never depend on the selection state — a selection swaps
 * ONLY the token-derived classes, never the segment's box. Every segment
 * keeps the 44px tap floor through `.ui-tap` (the painted tile is 36px
 * inside a 44px hit box) with the v4 double focus ring and `aria-pressed`
 * carrying the selection.
 */

import { useId } from "react";
import "../../components/ui/ui.css";
import type { ThemeAppearance, ThemePalette } from "../config/lib/theme-storage";
import type { AccountCopyKey } from "./copy";
import { cn } from "../../lib/utils";

type Copy = Record<AccountCopyKey, string>;

export interface ThemeSectionProps {
  readonly palette: ThemePalette;
  readonly appearance: ThemeAppearance;
  readonly onPalette: (palette: ThemePalette) => void;
  readonly onAppearance: (appearance: ThemeAppearance) => void;
  readonly copy: Copy;
}

/* The recessed track: one soft tonal groove, zero outer border. */
const TRACK = "grid flex-1 grid-cols-3 gap-0.5 rounded-[10px] bg-surface-subtle p-1";
/* The transparent outer box carries the 44px hit floor; the painted tile
 * inside is the compact 36px segment Linear/iOS-style. */
const SEGMENT_BOX = "ui-tap v4-focus-ring inline-flex items-center justify-center rounded-[8px] border-0 bg-transparent p-0";
const SEGMENT_PAINT_IDLE = "text-ink-secondary hover:text-ink";
const SEGMENT_PAINT_ACTIVE = "bg-surface font-semibold text-ink shadow-[0_1px_2px_rgb(0_0_0/0.08)]";

interface SegmentSpec<Value extends string> {
  readonly value: Value;
  readonly labelKey: AccountCopyKey;
  readonly langJa?: boolean;
  /** The palette swatch hue token, when the segment represents a palette. */
  readonly swatch?: string;
}

const PALETTE_SEGMENTS: readonly SegmentSpec<ThemePalette>[] = [
  { value: "torii", labelKey: "paletteTorii", langJa: true, swatch: "var(--color-theme-torii)" },
  { value: "sora", labelKey: "paletteSora", langJa: true, swatch: "var(--color-theme-sora)" },
  { value: "shinryoku", labelKey: "paletteShinryoku", langJa: true, swatch: "var(--color-theme-shinryoku)" },
];

/* 昼 / 夜 / 自動 — the artboard's reading order (Ryugi d-flow-1 settings). */
const APPEARANCE_SEGMENTS: readonly SegmentSpec<ThemeAppearance>[] = [
  { value: "light", labelKey: "appearanceLight" },
  { value: "dark", labelKey: "appearanceDark" },
  { value: "system", labelKey: "appearanceSystem" },
];

function segmentLabel(copy: Copy, spec: SegmentSpec<string>): React.ReactNode {
  const label = copy[spec.labelKey];
  return spec.langJa === true ? <span lang="ja">{label}</span> : label;
}

function SwatchDot({ hue }: Readonly<{ hue: string | undefined }>) {
  if (hue === undefined) return null;
  return <span aria-hidden="true" style={{ backgroundColor: hue }} className="size-2 shrink-0 rounded-full" />;
}

function Segment<Value extends string>({ spec, selected, onSelect, copy }: Readonly<{ spec: SegmentSpec<Value>; selected: boolean; onSelect: (value: Value) => void; copy: Copy }>) {
  const select = () => { onSelect(spec.value); };
  const paint = cn("inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-[8px] px-2 text-[13px] font-medium transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none", selected ? SEGMENT_PAINT_ACTIVE : SEGMENT_PAINT_IDLE);
  return (
    <button type="button" aria-pressed={selected} onClick={select} className={SEGMENT_BOX}>
      <span className={paint}><SwatchDot hue={spec.swatch} />{segmentLabel(copy, spec)}</span>
    </button>
  );
}

/* Both rows carry exactly three segments, so the recessed track's 3-column
 * grid is the whole layout: no wrap can ever orphan one segment on a 320px
 * fold, and a wider fold stretches the same columns. Each row names itself
 * with a visible muted sub-label, so Appearance and Palette never read as
 * one segmented soup. */
function SegmentRow<Value extends string>({ label, specs, selected, onSelect, copy }: Readonly<{ label: string; specs: readonly SegmentSpec<Value>[]; selected: Value; onSelect: (value: Value) => void; copy: Copy }>) {
  const labelId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <p id={labelId} className="m-0 text-caption text-ink-muted">{label}</p>
      <div role="group" aria-labelledby={labelId} className={TRACK}>{specs.map((spec) => <Segment key={spec.value} spec={spec} selected={spec.value === selected} onSelect={onSelect} copy={copy} />)}</div>
    </div>
  );
}

export function ThemeSection({ palette, appearance, onPalette, onAppearance, copy }: ThemeSectionProps) {
  return (
    <section aria-label={copy.appearanceSection} className="flex flex-col gap-3">
      <h3 className="m-0 text-caption font-semibold text-ink">{copy.appearanceSection}</h3>
      <SegmentRow label={copy.appearanceGroupLabel} specs={APPEARANCE_SEGMENTS} selected={appearance} onSelect={onAppearance} copy={copy} />
      <SegmentRow label={copy.paletteGroupLabel} specs={PALETTE_SEGMENTS} selected={palette} onSelect={onPalette} copy={copy} />
    </section>
  );
}
