import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { CSSProperties, ChangeEvent } from "react";
import { useDict } from "../../i18n/LocaleProvider";
import type { Dict } from "../../i18n/dictionaries";
import { LoginModal } from "../auth/ui/LoginModal";

/**
 * Direction contract (2026-08-30 from-zero round, owner-pinned keepers:
 * two columns, search box, image comparison, login; everything else free; no
 * mascot this round. FE-T4 note: the packaged class layer the original
 * contract pinned retired with the package — the pill shapes are now local
 * classes over the same `--color-*` token ramp, same visual direction).
 * THESIS: a postcard on the lawn — editorial cuteness, not a dashboard.
 *   The draggable anime/photo comparison is the product proof; the search pill
 *   is the only action that matters.
 * OWN-WORLD: leaf-green ground + leaf tile, ink text on green (AA), cream
 *   washi-taped tilted frame, teal accents, the inari CTA, quiet paper chips,
 *   the directory card pattern for route evidence.
 * STORY: "an anime scene → a route you can walk today". The slider proves it
 *   before any copy is parsed.
 * FIRST VIEWPORT: top bar (torii lockup + login) → left column: eyebrow chip,
 *   rounded headline with an inari highlight accent, lead, search, example chips →
 *   right column: tilted comparison frame. The hero owns the whole first
 *   screen (main is grid-rows-[auto_1fr_auto]); the output-sample row was cut
 *   2026-08-30 as premature — the comparison alone is the proof for now.
 *   Mascot stays shelved — the
 *   owner judged the current fox set mismatched with this world (2026-08-30).
 * FORM: free round, code-led. Cherry-crossing pair recovered from git history
 *   (compare/anime.jpg + real.jpg, deleted with the old landing in b68aca51c).
 * FINISH: unreviewed and undocumented is unfinished; this build ends with the
 *   finish review, the verdict, DESIGN.md, and every shipping raster carrying
 *   its provenance.
 */

const REPO_URL = "https://github.com/lifeodyssey/animichi";
const COMPARE = {
  anime: "/images/landing/compare/anime.jpg",
  real: "/images/landing/compare/real.jpg",
} as const;
/* Example chips share one quiet v4 paper treatment — the wash subtle
 * ground with the hairline frame; the text is the page ink. */

/** Two-tone lockup: ink first half, teal chip on the second. */
function BrandLockup({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return (
    <span className="flex items-center gap-2.5">
      <img src="/images/landing/torii.svg" alt="" width={40} height={40} />
      <span className="font-body text-2xl font-black text-ground-ink">{landing.brand_pre}<span className="ml-1 rounded-lg bg-primary px-2 py-0.5 text-primary-ink">{landing.brand_accent}</span></span>
    </span>
  );
}

function useLoginModal(): readonly [boolean, () => void, () => void] {
  const [open, setOpen] = useState(false);
  return [open, () => { setOpen(true); }, () => { setOpen(false); }] as const;
}

/** The login modal lives in the top bar next to its trigger; `position: fixed`
 * frees it from the header box. */
function TopBar({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  const [loginOpen, showLogin, hideLogin] = useLoginModal();
  return (
    <header className="flex w-full max-w-7xl items-center justify-between py-6">
      <BrandLockup landing={landing} />
      <button type="button" onClick={showLogin} className={LOGIN_BUTTON}>{landing.login}</button>
      <LoginModal open={loginOpen} onClose={hideLogin} returnTarget="/chat" />
    </header>
  );
}

/** Rounded gothic sell line; the em is an inari highlight sticker, box-cloned across lines.
 * The sticker is taller than the line, so the words are positioned: that paints
 * every word after every line's sticker, and none is covered. */
function HeroCopy({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return (
    <div className="grid justify-items-start gap-6 text-left">
      <span className="rounded-full bg-primary px-4 py-2 text-base font-black tracking-[0.12em] text-primary-ink">{landing.eyebrow}</span>
      <h1 className="m-0 max-w-[15ch] font-body text-[clamp(3rem,5.4vw,5.5rem)] font-black leading-[1.1] text-ground-ink"><span className="relative">{landing.headline_pre}</span><em className="not-italic"><span className="box-decoration-clone inline rounded-xl bg-inari-soft px-2 text-inari"><span className="relative">{landing.headline_em}</span></span></em></h1>
      <p className="m-0 max-w-[34rem] text-xl leading-9 text-ground-ink">{landing.lead}</p>
    </div>
  );
}

/* The pill family the doorway presses used to rent from the retired package:
 * 44px+ tap floors, the page's teal and inari grounds, the press shadow read
 * from `--shadow-press` like every 3rd-gen control on the page. Local classes
 * over the same `--color-*` ramp — the visual direction is unchanged. */
const PILL_BASE = "inline-flex min-h-[52px] items-center justify-center rounded-full border-2 px-6 py-2 text-lg font-bold no-underline shadow-[var(--shadow-press)] transition-transform duration-100 [line-height:1.35] hover:-translate-y-0.5 active:translate-y-1 active:shadow-none motion-reduce:transition-none motion-reduce:transform-none";
const LOGIN_BUTTON = `${PILL_BASE} border-primary bg-primary text-primary-ink`;
const SEARCH_BUTTON = `${PILL_BASE} w-full border-inari bg-inari text-on-inari sm:w-auto`;
const SEARCH_INPUT = "min-h-[52px] w-full flex-1 rounded-full border-2 border-primary bg-paper px-5 text-lg text-fg outline-none placeholder:text-muted-fg focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-ground-ink";

function HomeSearch({ home }: Readonly<{ home: Dict["home"] }>) {
  return (
    <form action="/chat" method="get" className="flex w-full max-w-2xl flex-col items-stretch gap-3 text-lg sm:flex-row sm:items-start">
      <input name="q" className={SEARCH_INPUT} placeholder={home.search_placeholder} aria-label={home.search_placeholder} />
      <button type="submit" className={SEARCH_BUTTON}>{home.search_cta}</button>
    </form>
  );
}

/** Document load on purpose, like the app bar's new-conversation anchor
 * (`ChatAppBar.tsx:53`): `?q=` opens a NEW conversation, and only a cold start
 * can guarantee that — a client navigation cannot reset a live scope. */
function ChipLink({ query }: Readonly<{ query: string }>) {
  return <a href={`/chat?q=${encodeURIComponent(query)}`} className="rounded-full border border-hairline bg-surface-subtle px-6 py-3 text-lg font-bold text-ink no-underline shadow-[var(--shadow-press)] transition-transform duration-100 hover:-translate-y-0.5 active:translate-y-1 active:shadow-none">{query}</a>;
}

function ExampleChips({ examples }: Readonly<{ examples: readonly string[] }>) {
  return (
    <div className="flex flex-wrap gap-3">
      {examples.map((q) => <ChipLink key={q} query={q} />)}
    </div>
  );
}

function useReveal(): readonly [number, (event: ChangeEvent<HTMLInputElement>) => void] {
  const [reveal, setReveal] = useState(50);
  const onChange = (event: ChangeEvent<HTMLInputElement>) => { setReveal(Number(event.target.value)); };
  return [reveal, onChange] as const;
}

/** One half of the comparison; the clipped copy reveals the anime frame. */
function ComparePane({ src, alt, label, clipped }: Readonly<{ src: string; alt: string; label: string; clipped: boolean }>) {
  return (
    <div className={clipped ? "absolute inset-0 [clip-path:inset(0_calc(100%_-_var(--reveal))_0_0)]" : "relative"}>
      <img src={src} alt={alt} className="aspect-video h-full w-full object-cover" />
      <span className={`absolute rounded-full bg-overlay px-2.5 py-1 text-xs font-bold text-primary-fg ${clipped ? "left-3 top-3" : "bottom-3 right-3"}`}>{label}</span>
    </div>
  );
}

function SeamArrows() {
  return (
    <svg viewBox="0 0 16 10" aria-hidden="true" className="size-4 fill-primary-strong">
      <path d="M5 1 1 5l4 4z" />
      <path d="M11 1l4 4-4 4z" />
    </svg>
  );
}

/** Draggable seam: an invisible range input spans the frame; the seam line and
 * knob ride the inherited `--reveal` so keyboard and touch both work. */
function SeamHandle({ value, onChange, label }: Readonly<{ value: number; onChange: (event: ChangeEvent<HTMLInputElement>) => void; label: string }>) {
  return (
    <>
      <div className="pointer-events-none absolute inset-y-0 left-[var(--reveal)] w-0.5 -translate-x-1/2 bg-paper" />
      <div className="pointer-events-none absolute top-1/2 left-[var(--reveal)] grid size-9 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-primary bg-paper shadow-[var(--shadow-press)]"><SeamArrows /></div>
      <input type="range" min={0} max={100} value={value} onChange={onChange} aria-label={label} className="absolute inset-0 size-full cursor-ew-resize opacity-0" />
    </>
  );
}

function CompareSlider({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  const [reveal, onChange] = useReveal();
  return (
    <div className="relative overflow-hidden rounded-lg" style={{ "--reveal": `${String(reveal)}%` } as CSSProperties}>
      <ComparePane src={COMPARE.real} alt={landing.comparison_real_alt} label={landing.comparison_real} clipped={false} />
      <ComparePane src={COMPARE.anime} alt={landing.comparison_anime_alt} label={landing.comparison_anime} clipped />
      <SeamHandle value={reveal} onChange={onChange} label={landing.comparison_aria} />
    </div>
  );
}

/** The washi-taped tilted postcard frame around the comparison. */
function CompareCard({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return (
    <div className="relative rotate-[3deg] rounded-2xl border-[12px] border-paper bg-paper shadow-[var(--shadow-press)]">
      <span className="absolute -top-4 left-10 h-5 w-16 -rotate-6 rounded-sm bg-primary-soft/80" />
      <span className="absolute -bottom-4 right-10 h-5 w-16 rotate-3 rounded-sm bg-primary-soft/80" />
      <CompareSlider landing={landing} />
    </div>
  );
}

function FooterLinks({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return (
    <nav aria-label={landing.footer_nav} className="flex gap-5">
      <Link to="/privacy" className="text-ground-ink underline underline-offset-4">{landing.privacy}</Link>
      <Link to="/terms" className="text-ground-ink underline underline-offset-4">{landing.terms}</Link>
      <a href={REPO_URL} target="_blank" rel="noreferrer" className="text-ground-ink underline underline-offset-4">{landing.github}</a>
    </nav>
  );
}

function LandingFooter({ landing }: Readonly<{ landing: Dict["landing"] }>) {
  return (
    <footer className="flex w-full max-w-7xl items-center justify-between pt-10 text-base font-bold">
      <span className="text-ground-ink">Animichi</span>
      <FooterLinks landing={landing} />
    </footer>
  );
}

function HeroLeft({ dict }: Readonly<{ dict: Dict }>) {
  return (
    <div className="grid justify-items-start gap-7">
      <HeroCopy landing={dict.landing} />
      <HomeSearch home={dict.home} />
      <ExampleChips examples={dict.landing.examples} />
    </div>
  );
}

function HeroGrid({ dict }: Readonly<{ dict: Dict }>) {
  return (
    <section className="grid w-full max-w-7xl items-center gap-16 py-6 lg:grid-cols-[5fr_6fr]">
      <HeroLeft dict={dict} />
      <CompareCard landing={dict.landing} />
    </section>
  );
}

const MAIN_CLASS = "grid min-h-dvh grid-rows-[auto_1fr_auto] justify-items-center overflow-x-clip px-6 pb-6 text-ground-ink [background-color:var(--color-ground)] [background-image:var(--leaf-tile-image)] [background-size:clamp(90px,18vw,260px)]";

function LandingSections({ dict }: Readonly<{ dict: Dict }>) {
  return (
    <>
      <HeroGrid dict={dict} />
      <LandingFooter landing={dict.landing} />
    </>
  );
}

/** The indexable body of `/` (owner 2026-08-23; from-zero direction-E round
 * 2026-08-30). Mobile hands off to /chat on the first effect; the search form
 * is a plain GET to /chat?q=… so it works before hydration. Log in opens the
 * magic-link modal in place — the visitor stays on the postcard, and the
 * mailed link carries them into /chat. */
export function DoorwaySummary() {
  const dict = useDict();
  return (
    <main className={MAIN_CLASS}>
      <TopBar landing={dict.landing} />
      <LandingSections dict={dict} />
    </main>
  );
}
