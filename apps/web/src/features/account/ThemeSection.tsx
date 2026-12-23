/**
 * `ThemeSection` — the zero-FOWT 3-theme switcher inside the in-place
 * Settings dialog: the seasonal palette row (`torii` / `sora` / `shinryoku`)
 * and the appearance row (`light` / `dark` / `system`). Pure props only —
 * the host owns the state (`useThemeSwitcher`), this surface only renders it
 * and reports the visitor's choice.
 *
 * Zero layout shift by construction: both rows are a fixed roster of pills
 * whose width never depends on the selection state — a selection swaps ONLY
 * the token-derived classes (accent soft ground, accent border), never the
 * pill's box. Every pill is a `ui-tap` 44px tap target with the v4 double
 * focus ring and `aria-pressed` carrying the selection.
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

const PILL_BASE = "ui-tap v4-focus-ring inline-flex items-center justify-center rounded-full border px-4 text-caption font-medium transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none";
const PILL_IDLE = "border-hairline bg-washi text-ink hover:bg-surface-subtle active:bg-surface-subtle";
const PILL_ACTIVE = "border-inari bg-inari-soft text-ink";

interface PillSpec<Value extends string> {
  readonly value: Value;
  readonly labelKey: AccountCopyKey;
  readonly langJa?: boolean;
}

const PALETTE_PILLS: readonly PillSpec<ThemePalette>[] = [
  { value: "torii", labelKey: "paletteTorii", langJa: true },
  { value: "sora", labelKey: "paletteSora", langJa: true },
  { value: "shinryoku", labelKey: "paletteShinryoku", langJa: true },
];

/* 昼 / 夜 / 自動 — the artboard's reading order (Ryugi d-flow-1 settings). */
const APPEARANCE_PILLS: readonly PillSpec<ThemeAppearance>[] = [
  { value: "light", labelKey: "appearanceLight" },
  { value: "dark", labelKey: "appearanceDark" },
  { value: "system", labelKey: "appearanceSystem" },
];

function pillLabel(copy: Copy, spec: PillSpec<string>): React.ReactNode {
  const label = copy[spec.labelKey];
  return spec.langJa === true ? <span lang="ja">{label}</span> : label;
}

function Pill<Value extends string>({ spec, selected, onSelect, copy }: Readonly<{ spec: PillSpec<Value>; selected: boolean; onSelect: (value: Value) => void; copy: Copy }>) {
  const select = () => { onSelect(spec.value); };
  const label = pillLabel(copy, spec);
  return <button type="button" aria-pressed={selected} onClick={select} className={cn(PILL_BASE, selected ? PILL_ACTIVE : PILL_IDLE)}>{label}</button>;
}

/* Both rows carry exactly three pills, so a balanced 3-column grid is the
 * whole layout: no wrap can ever orphan one pill on a 320px fold the way the
 * flex row did (Pixel QA r1), and a wider fold stretches the same columns
 * instead of re-wrapping. Long localized labels wrap inside their own pill
 * rather than breaking the columns. Each row names itself with a visible
 * muted sub-label, so Appearance and Palette never read as one pill soup. */
function PillRow<Value extends string>({ label, specs, selected, onSelect, copy }: Readonly<{ label: string; specs: readonly PillSpec<Value>[]; selected: Value; onSelect: (value: Value) => void; copy: Copy }>) {
  const labelId = useId();
  return (
    <div className="flex flex-col gap-1 md:flex-row md:items-center md:gap-3">
      <p id={labelId} className="text-caption text-ink-muted md:w-24 md:shrink-0">{label}</p>
      <div role="group" aria-labelledby={labelId} className="grid flex-1 grid-cols-3 gap-2">{specs.map((spec) => <Pill key={spec.value} spec={spec} selected={spec.value === selected} onSelect={onSelect} copy={copy} />)}</div>
    </div>
  );
}

export function ThemeSection({ palette, appearance, onPalette, onAppearance, copy }: ThemeSectionProps) {
  return (
    <section aria-label={copy.appearanceSection} className="flex flex-col gap-1.5">
      <h3 className="text-caption font-semibold text-ink">{copy.appearanceSection}</h3>
      <PillRow label={copy.appearanceGroupLabel} specs={APPEARANCE_PILLS} selected={appearance} onSelect={onAppearance} copy={copy} />
      <PillRow label={copy.paletteGroupLabel} specs={PALETTE_PILLS} selected={palette} onSelect={onPalette} copy={copy} />
    </section>
  );
}
