/**
 * `SpotPostcardOverlay` — the floating pure-white physical postcard anchored
 * bottom-right on the Option 1 Act 2 live map canvas (`d-flow-2-canvas.html`,
 * `step4b-d-flow-2-canvas.png`). Displays the active stop's reference still
 * inside a crisp 10%-outline `photo-frame` (or an interactive `44×44px` `‹›`
 * split curtain when both anime + field images exist), Kyoto Mincho title,
 * episode/location hint, optional hanko stamp, and a crisp `44×44px` close
 * button so the visitor can inspect the full map cleanly.
 */

import { useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import type { Point } from "@animichi/contract";
import type { WorkbenchCopy } from "./workbench-copy";

export type SpotPostcardOverlayProps = Readonly<{
  point: Point;
  fieldPhotoUrl?: string;
  checkedIn?: boolean;
  copy: WorkbenchCopy;
  onClose: () => void;
}>;

const INITIAL_SPLIT = 52;

function clampPct(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function keyDelta(key: string, current: number): number | undefined {
  if (key === "ArrowLeft" || key === "ArrowDown") return clampPct(current - 5);
  if (key === "ArrowRight" || key === "ArrowUp") return clampPct(current + 5);
  if (key === "Home") return 0;
  if (key === "End") return 100;
  return undefined;
}

function episodeTagText(point: Point, copy: WorkbenchCopy): string {
  if (point.episode === undefined) return copy.animeTag;
  return `${copy.animeTag} · ${copy.episodePrefix.replace("{ep}", String(point.episode))}`;
}

function PlaceholderPhoto({ point }: Readonly<{ point: Point }>) {
  return (
    <div className="flex size-full flex-col items-center justify-center gap-1 bg-surface-subtle text-ink-secondary">
      <img src="/brand/torii.svg" alt="" width={28} height={28} className="size-7 opacity-70" />
      <span lang="ja" className="max-w-[85%] truncate text-caption font-medium">{point.name}</span>
    </div>
  );
}

function SplitComparePhoto({ animeUrl, fieldUrl, point, copy }: Readonly<{ animeUrl: string; fieldUrl: string; point: Point; copy: WorkbenchCopy }>) {
  const [pct, setPct] = useState(INITIAL_SPLIT);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const dragging = useRef(false);
  const move = (clientX: number) => {
    const rect = frameRef.current?.getBoundingClientRect();
    if (rect !== undefined && rect.width > 0) setPct(clampPct(((clientX - rect.left) / rect.width) * 100));
  };
  return <SplitFrameBody frameRef={frameRef} dragging={dragging} move={move} pct={pct} setPct={setPct} animeUrl={animeUrl} fieldUrl={fieldUrl} point={point} copy={copy} />;
}

function splitPointerProps(dragging: { current: boolean }, move: (clientX: number) => void) {
  return {
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => { dragging.current = true; event.currentTarget.setPointerCapture(event.pointerId); move(event.clientX); },
    onPointerMove: (event: PointerEvent<HTMLButtonElement>) => { if (dragging.current) move(event.clientX); },
    onPointerUp: () => { dragging.current = false; },
    onPointerCancel: () => { dragging.current = false; },
  };
}

function SplitPhotosLayer({ animeUrl, fieldUrl, alt, pct }: Readonly<{ animeUrl: string; fieldUrl: string; alt: string; pct: number }>) {
  return (
    <>
      <img src={animeUrl} alt={alt} draggable={false} className="absolute inset-0 size-full object-cover" />
      <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${String(pct)}%)` }}><img src={fieldUrl} alt={alt} draggable={false} className="absolute inset-0 size-full object-cover" /></div>
      <div aria-hidden="true" style={{ left: `${String(pct)}%` }} className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_6px_rgb(0_0_0/0.35)]" />
    </>
  );
}

function handleSplitKey(event: KeyboardEvent<HTMLButtonElement>, pct: number, setPct: (n: number) => void): void {
  const next = keyDelta(event.key, pct);
  if (next !== undefined) { event.preventDefault(); setPct(next); }
}

function SplitSliderKnob({ pct, setPct, label, dragging, move }: Readonly<{ pct: number; setPct: (n: number) => void; label: string; dragging: { current: boolean }; move: (x: number) => void }>) {
  return (
    <button type="button" role="slider" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} style={{ left: `${String(pct)}%` }} onKeyDown={(event) => { handleSplitKey(event, pct, setPct); }} {...splitPointerProps(dragging, move)} className="ui-tap-icon v4-focus-ring absolute top-1/2 z-10 grid size-11 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize touch-none place-items-center rounded-full border-0 bg-transparent p-0">
      <span aria-hidden="true" className="grid size-[30px] place-items-center rounded-full bg-surface text-caption font-bold text-ink shadow-bar">‹›</span>
    </button>
  );
}

function SplitFrameBody({ frameRef, dragging, move, pct, setPct, animeUrl, fieldUrl, point, copy }: Readonly<{ frameRef: React.RefObject<HTMLDivElement | null>; dragging: { current: boolean }; move: (x: number) => void; pct: number; setPct: (n: number) => void; animeUrl: string; fieldUrl: string; point: Point; copy: WorkbenchCopy }>) {
  return (
    <div ref={frameRef} className="photo-frame relative h-[180px] w-full touch-pan-y rounded-[4px] bg-surface-subtle xl:h-[208px]">
      <SplitPhotosLayer animeUrl={animeUrl} fieldUrl={fieldUrl} alt={point.name} pct={pct} />
      <SplitSliderKnob pct={pct} setPct={setPct} label={copy.postcardAriaLabel} dragging={dragging} move={move} />
      <span className="pointer-events-none absolute left-2.5 top-2.5 rounded bg-black/45 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">{episodeTagText(point, copy)}</span>
      <span className="pointer-events-none absolute bottom-2.5 right-2.5 rounded bg-black/45 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">{copy.realTag}</span>
    </div>
  );
}

function SingleReferencePhoto({ animeUrl, point, copy }: Readonly<{ animeUrl: string; point: Point; copy: WorkbenchCopy }>) {
  return (
    <div className="photo-frame relative h-[180px] w-full rounded-[4px] bg-surface-subtle xl:h-[208px]">
      {animeUrl !== "" ? <><img src={animeUrl} alt={point.name} className="block size-full object-cover" /><span className="pointer-events-none absolute left-2.5 top-2.5 rounded bg-black/45 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">{episodeTagText(point, copy)}</span></> : <PlaceholderPhoto point={point} />}
    </div>
  );
}

function PostcardPhoto({ point, fieldPhotoUrl, copy }: Readonly<{ point: Point; fieldPhotoUrl?: string; copy: WorkbenchCopy }>) {
  const animeUrl = point.screenshot_url.trim();
  if (animeUrl !== "" && fieldPhotoUrl !== undefined && fieldPhotoUrl !== "") {
    return <SplitComparePhoto animeUrl={animeUrl} fieldUrl={fieldPhotoUrl} point={point} copy={copy} />;
  }
  return <SingleReferencePhoto animeUrl={animeUrl} point={point} copy={copy} />;
}

function HankoStamp({ checkedIn, copy }: Readonly<{ checkedIn: boolean; copy: WorkbenchCopy }>) {
  if (!checkedIn) return null;
  return <span className="shrink-0 -rotate-3 rounded-[6px] border-[1.8px] border-hanko px-2.5 py-0.5 font-display text-caption font-semibold text-hanko">{copy.hankoVisited}</span>;
}

function PostcardCloseButton({ label, onClose }: Readonly<{ label: string; onClose: () => void }>) {
  return (
    <button type="button" onClick={onClose} aria-label={label} className="ui-tap-icon v4-focus-ring grid size-11 shrink-0 place-items-center rounded-full border-0 bg-transparent p-0">
      <span aria-hidden="true" className="grid size-7 place-items-center rounded-full bg-surface-subtle text-caption font-semibold text-ink-secondary hover:bg-fill hover:text-ink">×</span>
    </button>
  );
}

function PostcardFooter({ point, checkedIn, copy, onClose }: Readonly<{ point: Point; checkedIn: boolean; copy: WorkbenchCopy; onClose: () => void }>) {
  const note = [point.title, point.episode === undefined ? undefined : copy.episodePrefix.replace("{ep}", String(point.episode))].filter(Boolean).join(" · ");
  return (
    <div className="flex items-center justify-between gap-2">
      <div className="min-w-0 flex-1"><strong lang="ja" className="block truncate font-display text-[1.0625rem] font-semibold leading-snug text-ink">{point.name}</strong>{note === "" ? null : <span className="block truncate text-caption text-ink-secondary">{note}</span>}</div>
      <HankoStamp checkedIn={checkedIn} copy={copy} /><PostcardCloseButton label={copy.closePostcardLabel} onClose={onClose} />
    </div>
  );
}

export function SpotPostcardOverlay({ point, fieldPhotoUrl, checkedIn = false, copy, onClose }: SpotPostcardOverlayProps) {
  return (
    <article data-gallery-postcard="" aria-label={`${copy.postcardAriaLabel}: ${point.name}`} className="pointer-events-auto absolute bottom-4 right-4 z-[var(--z-postcard)] flex w-[min(392px,calc(100%-32px))] flex-col gap-2.5 rounded-[16px] bg-surface p-3 text-ink shadow-postcard xl:bottom-5 xl:right-5 xl:w-[448px]">
      <PostcardPhoto point={point} fieldPhotoUrl={fieldPhotoUrl} copy={copy} />
      <PostcardFooter point={point} checkedIn={checkedIn} copy={copy} onClose={onClose} />
    </article>
  );
}
