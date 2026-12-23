/**
 * `DoorwaySummary` — the `/` Welcome Curtain rebuilt 1:1 to the approved
 * Ryugi `m-flow-1-welcome.html` artboard and `DESIGN.md` §3–4:
 *
 * 1. Exact 0.9s Senbon Torii Perspective Convergence SVG (`64×54px`, 0 KB
 *    video, respects `prefers-reduced-motion: reduce`), Kyoto Mincho wordmark
 *    `あにみち`, and 1-line subtitle with vermilion dot.
 * 2. Interactive Anime ↔ Reality Split Curtain (`photo-frame`, `rounded-[16px]`)
 *    comparing Suga Shrine anime frame and real-life perspective behind a
 *    `44×44px` accessible `role="slider"` handle (`touch-action: pan-y`).
 * 3. Strictly ONE solid vermilion primary CTA (`登録せず聖地を相談する →`),
 *    one quiet secondary CTA (`保存済みのしおりを開く`), returning-visitor
 *    caption, and accessible legal footer links.
 */

import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import "../../components/ui/ui.css";
import { useDict } from "../../i18n/LocaleProvider";
import type { Dict } from "../../i18n/dictionaries";
import { markWelcomeSeen } from "../../lib/welcome-storage";

const ANIME_SRC = "/welcome/suga-shrine-anime-source.webp";
const REAL_SRC = "/welcome/suga-shrine-reality-perspective-v2.webp";
const INITIAL_SPLIT_PCT = 52;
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

/** Exact 0.9s Senbon Torii Perspective Convergence SVG (`m-flow-1-welcome.html`). */
function SenbonToriiMark() {
  return (
    <svg className="h-[54px] w-16 shrink-0" viewBox="0 0 120 96" fill="none" aria-hidden="true">
      <path className="torii-arch-far" d="M36 36 H84 M44 36 V78 M76 36 V78" stroke="var(--color-accent)" strokeOpacity="0.22" strokeWidth="3.5" strokeLinecap="round" />
      <path className="torii-arch-mid" d="M26 27 H94 M36 27 V82 M84 27 V82" stroke="var(--color-accent)" strokeOpacity="0.44" strokeWidth="4.5" strokeLinecap="round" />
      <g className="torii-arch-near"><path d="M12 16 C40 23 80 23 108 16" stroke="var(--color-accent)" strokeWidth="7" strokeLinecap="round" /><path d="M22 31 H98" stroke="var(--color-accent)" strokeWidth="5.5" strokeLinecap="round" /><path d="M32 21 L28 86 M88 21 L92 86" stroke="var(--color-accent)" strokeWidth="6.5" strokeLinecap="round" /></g>
    </svg>
  );
}

function BrandOpening({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return (
    <header className="flex flex-col items-center gap-2 text-center lg:items-start lg:text-left">
      <SenbonToriiMark /><h1 lang="ja" className="m-0 pl-[0.12em] font-display text-[1.75rem] font-semibold leading-tight tracking-[0.12em] text-ink lg:pl-0 lg:text-[2.5rem]">あにみち</h1>
      <p className="m-0 inline-flex items-center gap-1.5 text-caption text-ink-secondary"><span>{landing.welcome_subtitle}</span><span aria-hidden="true" className="inline-block size-[7px] shrink-0 rounded-full bg-inari" /></p>
    </header>
  );
}

function useSplitCurtainDrag(setPct: (next: number) => void) {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const dragging = useRef(false);
  const update = (clientX: number) => {
    const node = frameRef.current;
    if (node !== null) setPct(pointerPercent(clientX, node.getBoundingClientRect()));
  };
  return { frameRef, dragging, update };
}

function curtainPointerHandlers(dragging: { current: boolean }, update: (clientX: number) => void) {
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

function CurtainHandle({ pct, label, setPct, dragging, update }: Readonly<{ pct: number; label: string; setPct: (next: number) => void; dragging: { current: boolean }; update: (clientX: number) => void }>) {
  return (
    <button type="button" role="slider" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} style={{ left: `${String(pct)}%` }} onKeyDown={(event) => { handleKeyMove(event, pct, setPct); }} {...curtainPointerHandlers(dragging, update)} className="ui-tap-icon v4-focus-ring absolute top-1/2 z-10 grid size-11 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize touch-none place-items-center rounded-full border-0 bg-transparent p-0">
      <span aria-hidden="true" className="grid size-[30px] place-items-center rounded-full bg-surface text-caption font-bold text-ink shadow-bar">‹›</span>
    </button>
  );
}

function CurtainImages({ pct, landing }: Readonly<{ pct: number; landing: Dict["landing"] }>) {
  return (
    <><img src={ANIME_SRC} alt={landing.comparison_anime_alt} draggable={false} className="absolute inset-0 block size-full object-cover" />
      <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${String(pct)}%)` }}><img src={REAL_SRC} alt={landing.comparison_real_alt} draggable={false} className="absolute inset-0 block size-full object-cover" /></div>
      <div aria-hidden="true" style={{ left: `${String(pct)}%` }} className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_6px_rgb(0_0_0/0.35)]" />
    </>
  );
}

const BADGE_CLASS = "pointer-events-none absolute top-3 rounded-[6px] bg-surface px-2.5 py-0.5 text-caption font-semibold text-ink";

function CurtainLabels({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return (
    <><span className={`${BADGE_CLASS} left-3`}>{landing.comparison_anime}</span><span className={`${BADGE_CLASS} right-3`}>{landing.comparison_real}</span>
      <span className="pointer-events-none absolute bottom-3 left-3 max-w-[calc(100%-24px)] truncate rounded-[6px] bg-surface px-2.5 py-1 text-caption font-semibold text-ink">{landing.welcome_caption}</span>
    </>
  );
}

function SplitCurtainHero({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  const [pct, setPct] = useState(INITIAL_SPLIT_PCT);
  const { frameRef, dragging, update } = useSplitCurtainDrag(setPct);
  return (
    <section ref={frameRef} aria-label={landing.comparison_aria} className="photo-frame relative h-[clamp(210px,45dvh,416px)] w-full shrink-0 touch-pan-y rounded-[16px] bg-surface-subtle md:h-[460px] lg:h-[clamp(480px,68dvh,600px)]">
      <CurtainImages pct={pct} landing={landing} /><CurtainHandle pct={pct} label={landing.comparison_aria} setPct={setPct} dragging={dragging} update={update} /><CurtainLabels landing={landing} />
    </section>
  );
}

const CTA_BASE = "ui-tap v4-focus-ring inline-flex h-11 w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-[11px] px-4 text-caption font-semibold no-underline transition-colors duration-[var(--dur-press)] ease-[var(--ease-out)] motion-reduce:transition-none";

function WelcomeCtaStack({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return (
    <div className="flex w-full flex-col gap-2.5">
      <Link to="/chat" onClick={markWelcomeSeen} className={`${CTA_BASE} bg-inari text-on-inari hover:bg-inari-pressed`}><span>{landing.welcome_cta_primary}</span><span aria-hidden="true">→</span></Link>
      <Link to="/routes" className={`${CTA_BASE} bg-surface-subtle text-ink hover:bg-fill`}>{landing.welcome_cta_secondary}</Link>
      <p className="m-0 text-center text-caption text-ink-secondary lg:text-left">{landing.welcome_return_hint}</p>
    </div>
  );
}

const LEGAL_LINK = "ui-tap v4-focus-ring inline-flex min-h-11 items-center rounded-full px-2 text-caption text-ink-secondary underline underline-offset-4 hover:text-ink";

function LegalFooter({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return (
    <footer className="flex justify-center lg:justify-start">
      <nav aria-label={landing.footer_nav} className="flex items-center gap-2"><Link to="/terms" className={LEGAL_LINK}>{landing.terms}</Link><span aria-hidden="true" className="text-ink-secondary">·</span><Link to="/privacy" className={LEGAL_LINK}>{landing.privacy}</Link></nav>
    </footer>
  );
}

const STAGE_GRID =
  "mx-auto grid min-h-[100dvh] w-full max-w-[402px] grid-cols-1 content-between gap-3 px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))] md:max-w-[560px] md:content-center md:gap-6 md:py-10 lg:max-w-[1040px] lg:grid-cols-[minmax(0,1fr)_minmax(0,1.08fr)] lg:items-center lg:gap-x-12 lg:gap-y-6 lg:px-8";

export function DoorwaySummary() {
  const { landing } = useDict();
  return (
    <main className="tnum min-h-[100dvh] w-full overflow-x-clip bg-washi text-ink">
      <div className={STAGE_GRID}><div className="lg:col-start-1 lg:row-start-1 lg:self-end"><BrandOpening landing={landing} /></div><div className="lg:col-start-2 lg:row-span-3 lg:row-start-1"><SplitCurtainHero landing={landing} /></div><div className="lg:col-start-1 lg:row-start-2"><WelcomeCtaStack landing={landing} /></div><div className="lg:col-start-1 lg:row-start-3 lg:self-start"><LegalFooter landing={landing} /></div></div>
    </main>
  );
}
