/**
 * Washi `Badge` and `Chip` — status and identity markers in the v4 token
 * language. `Badge` is read-only; `Chip` is the operable member: selectable,
 * dismissible, never below the 44px tap floor. Tones come only from the
 * v4-tokens families: Inari soft, the fox pair, the hanko check-in stamp and
 * the four semantic status grounds. A Bangumi marker carries its hue as a
 * number — the only inline-style exception in the primitives, because the
 * hue is data (`--bangumi-hue` derives `.bg-bangumi`), not a design token.
 */

import type { CSSProperties, ReactNode } from "react";
import "./ui.css";
import { cn } from "../../lib/utils";

export type BadgeTone = "neutral" | "inari" | "fox" | "hanko" | "positive" | "warning" | "negative" | "info";

export type BadgeProps = Readonly<{
  tone?: BadgeTone;
  /** Per-Bangumi dynamic hue (0–360 degrees); sets `--bangumi-hue` for `.bg-bangumi`. */
  bangumiHue?: number;
  className?: string;
  children: ReactNode;
}>;

export type ChipProps = Readonly<{
  tone?: BadgeTone;
  bangumiHue?: number;
  selected?: boolean;
  onSelect?: () => void;
  onDismiss?: () => void;
  dismissLabel?: string;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}>;

const BADGE_BASE = "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-caption font-medium";

const TONE_CLASSES: Readonly<Record<BadgeTone, string>> = {
  neutral: "bg-surface-subtle text-ink-secondary",
  inari: "bg-inari-soft text-ink",
  fox: "bg-fox-soft text-fox-ink",
  hanko: "bg-hanko text-on-inari rounded-[3px]",
  positive: "bg-positive text-on-inari",
  warning: "bg-fox-soft text-warning-ink",
  negative: "bg-negative text-on-inari",
  info: "bg-info text-on-inari",
};

function hueStyle(bangumiHue: number | undefined): CSSProperties | undefined {
  if (bangumiHue === undefined) return undefined;
  return { "--bangumi-hue": bangumiHue } as CSSProperties;
}

function toneClasses(tone: BadgeTone, bangumiHue: number | undefined): string {
  if (bangumiHue !== undefined) return "bg-bangumi text-on-inari";
  return TONE_CLASSES[tone];
}

export function Badge({ tone = "neutral", bangumiHue, className, children }: BadgeProps) {
  return (
    <span style={hueStyle(bangumiHue)} className={cn(BADGE_BASE, toneClasses(tone, bangumiHue), className)}>
      {children}
    </span>
  );
}

function DismissButton({ label, disabled, onDismiss }: Readonly<{ label: string; disabled: boolean; onDismiss: () => void }>) {
  return (
    <button type="button" aria-label={label} disabled={disabled} onClick={onDismiss} className="ui-tap-icon v4-focus-ring flex items-center justify-center rounded-full opacity-70 active:opacity-100 disabled:opacity-50">
      <span aria-hidden="true">×</span>
    </button>
  );
}

/** Selectable chips are buttons: the whole surface is the 44px tap target,
 * `aria-pressed` carries the selection, and selection deepens the tone with
 * the accent border — never a checkbox inside a button. The label surface
 * is a button ONLY when `onSelect` exists: a dismiss-only chip would
 * otherwise put a dead, focusable control with no click handler into the
 * tab order, so its label renders as a non-interactive span and the dismiss
 * button is the chip's single operable control. */
function chipFrame(selected: boolean, tone: BadgeTone): string {
  if (selected) return "border-inari";
  return tone === "neutral" ? "border-hairline" : "border-transparent";
}

function chipSurface(interactive: boolean, selected: boolean, disabled: boolean | undefined, onSelect: (() => void) | undefined, children: ReactNode) {
  const surfaceClass = "ui-tap v4-focus-ring inline-flex items-center rounded-full px-4 text-caption font-medium disabled:cursor-not-allowed disabled:opacity-50";
  if (!interactive) return <span className={surfaceClass}>{children}</span>;
  return <button type="button" aria-pressed={selected} disabled={disabled} onClick={onSelect} className={surfaceClass}>{children}</button>;
}

export function Chip({ tone = "neutral", bangumiHue, selected = false, onSelect, onDismiss, dismissLabel = "取り除く", disabled, className, children }: ChipProps) {
  const surface = chipSurface(onSelect !== undefined, selected, disabled, onSelect, children);
  const dismiss = onDismiss === undefined ? null : <DismissButton label={dismissLabel} disabled={disabled === true} onDismiss={onDismiss} />;
  const frame = cn("inline-flex items-center rounded-full border", chipFrame(selected, tone), toneClasses(tone, bangumiHue), className);
  return <span style={hueStyle(bangumiHue)} className={frame}>{surface}{dismiss}</span>;
}
