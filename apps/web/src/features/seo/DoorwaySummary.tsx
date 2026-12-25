/**
 * `DoorwaySummary` — the `/` Search-First hero rebuilt to the owner-locked
 * FE-T4 direction (owner 2026-12-23, item 181): keep the Kyoto Washi light
 * minimal ground, adopt live `main`'s 45/55 first-screen direct-search
 * composition, and put the real 16:9 *5 Centimeters per Second* Sangubashi
 * No. 1 Crossing compare pair back as the visual proof.
 *
 * 1. Ultra-quiet minimal top bar: torii mark + Kyoto Mincho `あにみち`
 *    wordmark on the left, borderless text links on the right. Zero thick
 *    borders anywhere.
 * 2. Desktop `>= 1024px`: balanced 45/55 golden split — Kyoto Mincho
 *    headline, one calm subtitle line, the elevated Search-First pill input
 *    (one solid Inari Vermilion CTA submitting straight to `/chat?q=`), and
 *    three quiet borderless quick-jump anime chips on the left; the crisp
 *    pure-white gallery photo frame on the right, gently tilted.
 * 3. The compare pair stays locked to `aspect-video` (16:9) — NEVER
 *    vertical-cropped — behind a `44×44px` accessible `role="slider"` handle
 *    with ONLY two tiny dark frosted-glass corner tags (`アニメ` top-left,
 *    `実景` bottom-right). Zero white sticker bars, zero drag instructions.
 * 4. Mobile `320–767px`: top bar → concise headline → the 16:9 frame right
 *    in the first viewport → search input + chips directly beneath, so the
 *    proof image lives above the fold on a `375×812` phone.
 * 5. Ultra-quiet footer: one unobtrusive legal line, zero rules or boxes.
 */

import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import "../../components/ui/ui.css";
import { useDict } from "../../i18n/LocaleProvider";
import type { Dict } from "../../i18n/dictionaries";
import { markWelcomeSeen } from "../../lib/welcome-storage";

const ANIME_SRC = "/images/landing/compare/anime.jpg";
const REAL_SRC = "/images/landing/compare/real.jpg";
const TORII_SRC = "/images/landing/torii.svg";
const INITIAL_SPLIT_PCT = 50;
const KEY_STEP = 5;
const SHIFT_KEY_STEP = 15;

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function pointerPercent(clientX: number, rect: DOMRect): number {
  if (rect.width <= 0) return INITIAL_SPLIT_PCT;
  return clampPercent(((clientX - rect.left) / rect.width) * 100);
}

function nextSliderPercent(key: string, current: number, shift: boolean): number | undefined {
  const step = shift ? SHIFT_KEY_STEP : KEY_STEP;
  if (key === "ArrowLeft" || key === "ArrowDown") return clampPercent(current - step);
  if (key === "ArrowRight" || key === "ArrowUp") return clampPercent(current + step);
  if (key === "Home") return 0;
  if (key === "End") return 100;
  return undefined;
}

function BrandLockup() {
  return (
    <span className="flex shrink-0 items-center gap-2 whitespace-nowrap">
      <img src={TORII_SRC} alt="" width={26} height={26} className="size-[26px]" />
      <span lang="ja" className="font-display text-[1.25rem] font-semibold tracking-[0.08em] text-ink">あにみち</span>
    </span>
  );
}

const TOP_LINK_BASE = "ui-tap v4-focus-ring shrink-0 items-center whitespace-nowrap rounded-full px-2.5 text-sm font-medium text-ink-secondary no-underline transition-colors hover:text-ink";
const TOP_LINK = `inline-flex ${TOP_LINK_BASE}`;
/* The rail links to My Bookmarks and the catalog are desktop companions:
 * below `sm` the bar carries only the brand and the sign-in entry, because
 * four nowrap Japanese items cannot share one 320–375px line. On mobile the
 * doorway is a search-first landing — the visitor reaches the library by
 * searching into the stage shell (or via the sign-in entry), so no in-page
 * mobile links to them are kept. `hidden` must not share the element with a
 * base `inline-flex`: Tailwind emits both display utilities unconditionally,
 * so the hidden pair carries no display class of its own at small width. */
const TOP_LINK_SECONDARY = `hidden sm:inline-flex ${TOP_LINK_BASE}`;

function TopNav({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return (
    <nav aria-label={landing.nav_label} className="flex items-center gap-1 sm:gap-2"><Link to="/routes" className={TOP_LINK_SECONDARY}>{landing.nav_routes}</Link><Link to="/anime" className={TOP_LINK_SECONDARY}>{landing.nav_anime}</Link><Link to="/settings" className={TOP_LINK}>{landing.nav_login}</Link></nav>
  );
}

function TopBar({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return (
    <header className="mx-auto flex h-16 w-full max-w-[1200px] shrink-0 items-center justify-between px-5 sm:px-8"><BrandLockup /><TopNav landing={landing} /></header>
  );
}

function HeroEm({ text }: Readonly<{ text: string }>) {
  if (text.trim() === "" || text.trim() === "-") return null;
  return <em className="not-italic"><span className="box-decoration-clone rounded-[4px] bg-inari-soft px-1 text-inari">{text}</span></em>;
}

function HeroHeadline({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return (
    <h1 className="m-0 max-w-[18ch] font-display text-[1.9rem] font-semibold leading-[1.25] tracking-tight text-ink [text-wrap:balance] sm:text-[2.25rem] sm:leading-[1.2] xl:text-[2.75rem]">{landing.hero_pre}<HeroEm text={landing.hero_em} />{landing.hero_post.trim() === "-" ? "" : landing.hero_post}</h1>
  );
}

function HeroCopy({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return (
    <div className="flex flex-col gap-3 sm:gap-4">
      <HeroHeadline landing={landing} />
      <p className="m-0 max-w-[34rem] text-sm leading-relaxed text-ink-secondary sm:text-base">{landing.hero_sub}</p>
    </div>
  );
}

function rememberAndSubmit(event: { readonly currentTarget: HTMLFormElement; preventDefault: () => void }): void {
  const input = event.currentTarget.querySelector<HTMLInputElement>("input[name=q]");
  if (input?.value.trim() === "") event.preventDefault();
  else markWelcomeSeen();
}

function SearchForm({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return (
    <form action="/chat" method="get" onSubmit={rememberAndSubmit} className="flex w-full items-center gap-2 rounded-full bg-surface p-1.5 pl-4 shadow-bar sm:pl-5">
      <input type="search" name="q" aria-label={landing.search_placeholder} placeholder={landing.search_placeholder} className="ui-tap-input min-w-0 flex-1 border-0 bg-transparent text-sm text-ink outline-none placeholder:text-ink-secondary sm:text-base" />
      <button type="submit" className="ui-tap v4-focus-ring inline-flex h-11 shrink-0 items-center whitespace-nowrap rounded-full bg-inari px-4 text-sm font-semibold text-on-inari transition-colors hover:bg-inari-pressed sm:px-5">{landing.search_cta}</button>
    </form>
  );
}

function QuickChips({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return (
    <div className="mt-4 flex flex-wrap gap-2">
      {landing.quick_works.map((work) => (
        <a key={work} href={`/chat?q=${encodeURIComponent(work)}`} onClick={markWelcomeSeen} lang="ja" className="ui-tap v4-focus-ring inline-flex items-center rounded-full border-0 bg-surface-subtle px-3.5 py-1.5 text-sm text-ink-secondary no-underline transition-colors hover:bg-fill hover:text-ink">{work}</a>
      ))}
    </div>
  );
}

function useSplitDrag(setPct: (next: number) => void) {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const dragging = useRef(false);
  const update = (clientX: number) => {
    const node = frameRef.current;
    if (node !== null) setPct(pointerPercent(clientX, node.getBoundingClientRect()));
  };
  return { frameRef, dragging, update };
}

function splitPointerHandlers(dragging: { current: boolean }, update: (clientX: number) => void) {
  return {
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => { dragging.current = true; event.currentTarget.setPointerCapture(event.pointerId); update(event.clientX); },
    onPointerMove: (event: PointerEvent<HTMLButtonElement>) => { if (dragging.current) update(event.clientX); },
    onPointerUp: () => { dragging.current = false; },
    onPointerCancel: () => { dragging.current = false; },
  };
}

function handleKeyMove(event: KeyboardEvent<HTMLButtonElement>, pct: number, setPct: (next: number) => void): void {
  const next = nextSliderPercent(event.key, pct, event.shiftKey);
  if (next === undefined) return;
  event.preventDefault();
  setPct(next);
}

function CompareHandle({ pct, label, setPct, dragging, update }: Readonly<{ pct: number; label: string; setPct: (next: number) => void; dragging: { current: boolean }; update: (clientX: number) => void }>) {
  return (
    <button type="button" role="slider" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} style={{ left: `${String(pct)}%` }} onKeyDown={(event) => { handleKeyMove(event, pct, setPct); }} {...splitPointerHandlers(dragging, update)} className="ui-tap-icon v4-focus-ring absolute top-1/2 z-10 grid size-11 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize touch-none place-items-center rounded-full border-0 bg-transparent p-0">
      <span aria-hidden="true" className="grid size-[30px] place-items-center rounded-full bg-surface text-caption font-bold text-ink shadow-bar">‹›</span>
    </button>
  );
}

const FROST_TAG = "pointer-events-none absolute z-10 rounded bg-black/45 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm";

function CompareDivider({ pct }: Readonly<{ pct: number }>) {
  return <div aria-hidden="true" style={{ left: `${String(pct)}%` }} className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_6px_rgb(0_0_0/0.35)]" />;
}

function CompareTags({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return <><span className={`${FROST_TAG} left-2.5 top-2.5`}>{landing.comparison_anime}</span><span className={`${FROST_TAG} bottom-2.5 right-2.5`}>{landing.comparison_real}</span></>;
}

const COMPARE_IMG = "absolute inset-0 block size-full object-cover";

function CompareImages({ pct, landing }: Readonly<{ pct: number; landing: Dict["landing"] }>) {
  return (
    <>
      <img src={REAL_SRC} alt={landing.comparison_real_alt} draggable={false} className={COMPARE_IMG} />
      <div className="absolute inset-0" style={{ clipPath: `inset(0 ${String(100 - pct)}% 0 0)` }}><img src={ANIME_SRC} alt={landing.comparison_anime_alt} draggable={false} className={COMPARE_IMG} /></div>
      <CompareDivider pct={pct} /><CompareTags landing={landing} />
    </>
  );
}

function CompareSlider({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  const [pct, setPct] = useState(INITIAL_SPLIT_PCT);
  const { frameRef, dragging, update } = useSplitDrag(setPct);
  const stage = <div ref={frameRef} className="relative aspect-video w-full touch-pan-y overflow-hidden rounded-[10px] bg-surface-subtle"><CompareImages pct={pct} landing={landing} /><CompareHandle pct={pct} label={landing.comparison_aria} setPct={setPct} dragging={dragging} update={update} /></div>;
  return <section aria-label={landing.comparison_aria} className="rounded-[16px] bg-surface p-2.5 shadow-postcard transition-transform duration-300 ease-out lg:-rotate-1 lg:hover:rotate-0 motion-reduce:transition-none">{stage}</section>;
}

const LEGAL_LINK = "ui-tap v4-focus-ring inline-flex min-h-11 items-center rounded-full px-1 text-caption text-ink-secondary no-underline underline-offset-4 hover:text-ink hover:underline";

function LegalNav({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return (
    <nav aria-label={landing.footer_nav} className="flex items-center gap-1.5"><Link to="/terms" className={LEGAL_LINK}>{landing.terms}</Link><span aria-hidden="true" className="text-caption text-ink-secondary">·</span><Link to="/privacy" className={LEGAL_LINK}>{landing.privacy}</Link></nav>
  );
}

function LegalFooter({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return (
    <footer className="mx-auto flex w-full max-w-[1200px] shrink-0 justify-center px-5 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-8 lg:justify-start"><LegalNav landing={landing} /></footer>
  );
}

/** Desktop reads as one balanced 45/55 row: the frame owns the right column
 * across both left rows. Mobile keeps its own reading order — headline,
 * then the 16:9 proof frame inside the first viewport, then the search. */
const HERO_GRID =
  "mx-auto grid w-full max-w-[1200px] grid-cols-1 content-start gap-6 px-5 pb-6 pt-2 sm:px-8 lg:min-h-[calc(100dvh-112px)] lg:grid-cols-[minmax(0,45fr)_minmax(0,55fr)] lg:items-center lg:content-center lg:gap-14 lg:pb-10 lg:pt-0";

function HeroLeft({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return <div className="flex flex-col gap-5 sm:gap-6 lg:col-start-1 lg:row-start-1"><HeroCopy landing={landing} /></div>;
}

function HeroActions({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return <div className="flex flex-col lg:col-start-1 lg:row-start-2"><SearchForm landing={landing} /><QuickChips landing={landing} /></div>;
}

function HeroSplit({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return (
    <div className={HERO_GRID}><HeroLeft landing={landing} /><div className="lg:col-start-2 lg:row-span-2 lg:row-start-1"><CompareSlider landing={landing} /></div><HeroActions landing={landing} /></div>
  );
}

export function DoorwaySummary() {
  const { landing } = useDict();
  return (
    <main className="tnum flex min-h-[100dvh] w-full flex-col overflow-x-clip bg-washi text-ink"><TopBar landing={landing} /><HeroSplit landing={landing} /><LegalFooter landing={landing} /></main>
  );
}
