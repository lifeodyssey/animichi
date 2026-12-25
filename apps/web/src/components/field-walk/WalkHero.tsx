/**
 * `WalkHero` — the full-bleed Act 4 field compare stage (`m-flow-4-walk-hanko`):
 * edge-to-edge anime ↔ reality split curtain with a `44×44px` `‹›` slider
 * handle, floating translucent glass top bar (`← しおり` + progress), corner
 * tags, and a right-pane empty-photo prompt that clears the handle at 320px.
 */

import { useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent, ReactNode, RefObject } from "react";
import type { Point } from "@animichi/contract";
import type { PointPostcardCompareLabels } from "../../features/pilgrimage-stage/PointPostcardCompare";
import type { WalkLocale } from "./lib/walk-copy";
import { walkCopy } from "./lib/walk-copy";

export type WalkHeroProps = Readonly<{
  point: Point;
  animeUrl?: string;
  fieldPhotoUrl?: string;
  labels: PointPostcardCompareLabels;
  locale: WalkLocale;
  backHref: string;
  progressText: string;
}>;

const INITIAL_SPLIT = 52;
const KEY_STEP = 5;

function clampPct(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function keyTarget(key: string, current: number): number | undefined {
  if (key === "ArrowLeft" || key === "ArrowDown") return clampPct(current - KEY_STEP);
  if (key === "ArrowRight" || key === "ArrowUp") return clampPct(current + KEY_STEP);
  if (key === "Home") return 0;
  if (key === "End") return 100;
  return undefined;
}

function dragHandlers(dragging: { current: boolean }, move: (clientX: number) => void) {
  return {
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => { dragging.current = true; event.currentTarget.setPointerCapture(event.pointerId); move(event.clientX); },
    onPointerMove: (event: PointerEvent<HTMLButtonElement>) => { if (dragging.current) move(event.clientX); },
    onPointerUp: () => { dragging.current = false; },
    onPointerCancel: () => { dragging.current = false; },
  };
}

function useWalkSlider() {
  const [pct, setPct] = useState(INITIAL_SPLIT);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const dragging = useRef(false);
  const move = (clientX: number) => { const rect = frameRef.current?.getBoundingClientRect(); if (rect !== undefined && rect.width > 0) setPct(clampPct(((clientX - rect.left) / rect.width) * 100)); };
  return { pct, setPct, frameRef, drag: dragHandlers(dragging, move) };
}

function onSliderKey(event: KeyboardEvent<HTMLButtonElement>, pct: number, setPct: (next: number) => void): void {
  const next = keyTarget(event.key, pct);
  if (next === undefined) return;
  event.preventDefault();
  setPct(next);
}

function EmptyFieldPane({ labels }: Readonly<{ labels: PointPostcardCompareLabels }>) {
  return (
    <div className="absolute inset-y-0 left-1/2 right-0 flex flex-col items-center justify-center gap-2 bg-surface-subtle pl-8 pr-3">
      <svg aria-hidden="true" viewBox="0 0 20 20" className="size-6 text-ink-secondary" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"><path d="M2.5 6.5h3l1.5-2h6l1.5 2h3v10h-15z" /><circle cx="10" cy="11" r="3" /></svg>
      <span className="whitespace-nowrap text-center text-caption text-ink-secondary">{labels.fieldPlaceholder}</span>
    </div>
  );
}

function BaseFieldLayer({ fieldPhotoUrl, labels }: Readonly<{ fieldPhotoUrl?: string; labels: PointPostcardCompareLabels }>) {
  if (fieldPhotoUrl !== undefined && fieldPhotoUrl !== "") {
    return <img src={fieldPhotoUrl} alt={labels.fieldPhotoAlt} className="absolute inset-0 h-full w-full object-cover" draggable={false} />;
  }
  return <EmptyFieldPane labels={labels} />;
}

function TopAnimeLayer({ animeUrl, labels, pct }: Readonly<{ animeUrl?: string; labels: PointPostcardCompareLabels; pct: number }>) {
  if (animeUrl !== undefined && animeUrl !== "") {
    return <img src={animeUrl} alt={labels.animeFrameAlt} className="absolute inset-0 h-full w-full object-cover" style={{ clipPath: `inset(0 ${String(100 - pct)}% 0 0)` }} draggable={false} />;
  }
  return (
    <div className="absolute inset-y-0 left-0 right-1/2 flex items-center justify-center bg-surface-subtle pl-3 pr-8">
      <span className="text-center text-caption text-ink-secondary">{labels.animePlaceholder}</span>
    </div>
  );
}

function WalkHandle({ pct, setPct, drag, label }: Readonly<{ pct: number; setPct: (next: number) => void; drag: ReturnType<typeof useWalkSlider>["drag"]; label: string }>) {
  return (
    <button type="button" role="slider" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} style={{ left: `${String(pct)}%` }} onKeyDown={(event) => { onSliderKey(event, pct, setPct); }} {...drag} className="ui-tap-icon v4-focus-ring absolute top-1/2 z-10 grid size-11 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize touch-none place-items-center rounded-full border-0 bg-transparent p-0">
      <span aria-hidden="true" className="grid size-[30px] place-items-center rounded-full bg-surface text-caption font-bold text-ink shadow-bar">‹›</span>
    </button>
  );
}

function HeroGlass({ href, backLabel, backAriaLabel, progressText }: Readonly<{ href: string; backLabel: string; backAriaLabel: string; progressText: string }>) {
  return (
    <div className="absolute left-3.5 right-3.5 top-3.5 z-20 flex items-center justify-between gap-2">
      <a href={href} aria-label={backAriaLabel} className="ui-tap v4-focus-ring inline-flex h-11 items-center gap-1.5 rounded-full bg-black/45 px-3.5 text-caption font-semibold text-white no-underline backdrop-blur-sm"><span aria-hidden="true">←</span><span>{backLabel}</span></a>
      <span className="inline-flex h-11 items-center gap-1.5 rounded-full bg-black/45 px-3.5 text-caption font-semibold tabular-nums text-white backdrop-blur-sm">{progressText}</span>
    </div>
  );
}

const HERO_TAG = "rounded-[6px] bg-black/45 px-2.5 py-1 text-caption font-semibold text-white backdrop-blur-sm";

function animeTagText(point: Point, locale: WalkLocale): string {
  const suffix = point.episode === undefined ? "" : ` ${walkCopy("episodePrefix", locale).replace("{ep}", String(point.episode))}`;
  return `${walkCopy("heroAnimeTag", locale)}${suffix}`;
}

function HeroTags({ point, locale }: Readonly<{ point: Point; locale: WalkLocale }>) {
  return (
    <div className="pointer-events-none absolute bottom-3 left-3.5 right-3.5 z-20 flex items-center justify-between gap-2">
      <span className={HERO_TAG}>{animeTagText(point, locale)}</span>
      <span className={HERO_TAG}>{walkCopy("heroFieldTag", locale)}</span>
    </div>
  );
}

function HeroDivider({ pct }: Readonly<{ pct: number }>) {
  return <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_6px_rgb(0_0_0/0.35)]" style={{ left: `${String(pct)}%` }} />;
}

/* The hero reads as a photograph, not a viewport fraction: the natural 4:3
 * frame caps at 440px on the desktop reading measure and never crowds the
 * action row off the fold on a 320×568 field phone. */
function HeroStage({ label, frameRef, children }: Readonly<{ label: string; frameRef: RefObject<HTMLDivElement | null>; children: ReactNode }>) {
  return <section aria-label={label} className="relative h-[48dvh] min-h-[240px] max-h-[420px] w-full shrink-0 overflow-hidden bg-surface-subtle max-[359px]:h-[210px] max-[359px]:min-h-[210px]"><div ref={frameRef} className="absolute inset-0">{children}</div></section>;
}

export function WalkHero({ point, animeUrl, fieldPhotoUrl, labels, locale, backHref, progressText }: WalkHeroProps) {
  const { pct, setPct, frameRef, drag } = useWalkSlider();
  const layers = <><BaseFieldLayer fieldPhotoUrl={fieldPhotoUrl} labels={labels} /><TopAnimeLayer animeUrl={animeUrl} labels={labels} pct={pct} /><HeroDivider pct={pct} /><WalkHandle pct={pct} setPct={setPct} drag={drag} label={labels.sliderLabel} /></>;
  return (
    <HeroStage label={labels.postcardLabel ?? point.name} frameRef={frameRef}>
      {layers}<HeroGlass href={backHref} backLabel={walkCopy("backLabel", locale)} backAriaLabel={walkCopy("backAriaLabel", locale)} progressText={progressText} /><HeroTags point={point} locale={locale} />
    </HeroStage>
  );
}
