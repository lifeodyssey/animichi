/**
 * `SavedRouteLibraryView` — the `/routes` library of the visitor's saved
 * routes as a visual travel journal: a breathing grid of route cards, each
 * leading with its 16:10 cover (or the quiet torii tile when the wire
 * carries no photo), a frosted status tag on the cover, the Kyoto Mincho
 * title and the facts line underneath. The whole card is the link into its
 * timetable — no per-row buttons, no hairline table. Pure props: the route
 * boundary owns the `useMyRoutes` read and auth posture.
 */

import { Link } from "@tanstack/react-router";
import "../../components/ui/ui.css";
import { StateNotice } from "../../components/ui/StateNotice";
import { cn } from "../../lib/utils";
import type { Locale } from "../../i18n/locales";
import type { AccountCopyKey } from "./copy";
import type { SavedRouteRow } from "./lib/saved-route-rows";
import { fallbackHueOf, formatUpdatedAt } from "./lib/saved-route-rows";

type Copy = Record<AccountCopyKey, string>;

export type LibraryState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly onRetry?: () => void }
  | { readonly kind: "signedOut"; readonly onSignIn?: () => void }
  | { readonly kind: "ready"; readonly rows: readonly SavedRouteRow[] };

export interface SavedRouteLibraryViewProps {
  readonly state: LibraryState;
  readonly copy: Copy;
  readonly locale: Locale;
}

const ACTION = "ui-tap v4-focus-ring inline-flex items-center justify-center rounded-full border px-4 text-caption font-medium no-underline transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none";
const ACTIVE_CTA = "border-transparent bg-inari text-on-inari hover:bg-inari-pressed";

function durationCopy(total: number, label: string, unit: string): string {
  return `${label} ${String(total)}${unit}`;
}

function DurationSplit({ row, copy }: Readonly<{ row: SavedRouteRow; copy: Copy }>) {
  if (row.transitMinutes === undefined && row.walkMinutes === undefined) return null;
  const parts: string[] = [];
  if (row.transitMinutes !== undefined) parts.push(durationCopy(row.transitMinutes, copy.transitLabel, copy.minutesUnit));
  if (row.walkMinutes !== undefined) parts.push(durationCopy(row.walkMinutes, copy.walkLabel, copy.minutesUnit));
  return <span className="tabular-nums">{parts.join(" · ")}</span>;
}

function stageCopyKeyOf(status: SavedRouteRow["status"]): AccountCopyKey {
  if (status === "draft") return "stageDraft";
  return status === "completed" ? "stageCompleted" : "stageSaved";
}

/* The status reads on the cover as a frosted tag — the same dark frosted
 * chip vocabulary every photo overlay in the app carries, never a solid
 * white sticker. */
function StatusTag({ row, copy }: Readonly<{ row: SavedRouteRow; copy: Copy }>) {
  return <span className="absolute left-2.5 top-2.5 rounded-[6px] bg-black/45 px-2 py-1 text-caption font-semibold text-white backdrop-blur-sm">{copy[stageCopyKeyOf(row.status)]}</span>;
}

/* The hue is data, so the wash is computed inline — a very light, low-chroma
 * tint of the route's deterministic hue over the paper ground. Self-contained
 * on purpose: the feature never imports the directory feature's stylesheet. */
function fallbackTileStyle(hueDegrees: number): import("react").CSSProperties {
  return { background: `oklch(0.93 0.035 ${String(hueDegrees)})` };
}

/* No photo is not a failure state: the fallback is a quiet geometric torii
 * tile washed in the route's own deterministic hue — never a labelled map of
 * a city the route does not visit. */
function ToriiTile({ row }: Readonly<{ row: SavedRouteRow }>) {
  return (
    <span aria-hidden="true" style={fallbackTileStyle(fallbackHueOf(row.id))} className="absolute inset-0 block">
      <img src="/brand/torii.svg" alt="" width={40} height={40} className="absolute left-1/2 top-1/2 size-10 -translate-x-1/2 -translate-y-1/2 opacity-45" />
    </span>
  );
}

function CardCover({ row, copy }: Readonly<{ row: SavedRouteRow; copy: Copy }>) {
  const cover = row.coverUrl;
  return (
    <span className="relative block aspect-[16/10] w-full overflow-hidden rounded-t-[12px] bg-surface-subtle">
      {cover === undefined || cover === "" ? <ToriiTile row={row} /> : <img src={cover} alt="" loading="lazy" className="absolute inset-0 block size-full object-cover" />}
      <StatusTag row={row} copy={copy} />
    </span>
  );
}

function CardMeta({ row, copy, locale }: Readonly<{ row: SavedRouteRow; copy: Copy; locale: string }>) {
  return (
    <div className="m-0 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-ink-secondary">
      <span className="tabular-nums">{`${String(row.stopCount)} ${copy.stopsUnit}`}</span>
      <DurationSplit row={row} copy={copy} />
      <span>{`${copy.updatedPrefix} ${formatUpdatedAt(row.updatedAt, locale)}`}</span>
    </div>
  );
}

function CardBody({ row, copy, locale }: Readonly<{ row: SavedRouteRow; copy: Copy; locale: string }>) {
  return (
    <div className="flex flex-col gap-1 px-3.5 pb-3.5 pt-2.5">
      <span className="min-w-0 truncate font-display text-[1.0625rem] font-semibold leading-snug text-ink">{row.title}</span>
      {row.bangumiBadges.length === 0 ? null : <span lang="ja" className="truncate text-caption text-ink-secondary">{row.bangumiBadges.map((badge) => badge.name).join("、")}</span>}
      <CardMeta row={row} copy={copy} locale={locale} />
    </div>
  );
}

/* One journal card: the whole surface navigates into the route's timetable.
 * Flat washi paper with a soft lift on hover — no boxed chrome. */
function LibraryCard({ row, copy, locale }: Readonly<{ row: SavedRouteRow; copy: Copy; locale: string }>) {
  return (
    <li>
      <Link to="/routes/$routeId" params={{ routeId: row.id }} className="v4-focus-ring group flex h-full flex-col overflow-hidden rounded-[12px] bg-surface no-underline shadow-[0_1px_2px_rgb(35_33_31/0.06)] transition-transform duration-[var(--v4-motion-exit)] motion-reduce:transition-none hover:-translate-y-0.5 hover:shadow-bar active:scale-[0.99]">
        <CardCover row={row} copy={copy} /><CardBody row={row} copy={copy} locale={locale} />
      </Link>
    </li>
  );
}

function EmptyLibrary({ copy }: Readonly<{ copy: Copy }>) {
  const cta = <Link to="/chat" className={cn(ACTION, "mt-2", ACTIVE_CTA)}>{copy.beginPilgrimage}</Link>;
  return <StateNotice state="empty" title={copy.libraryEmptyTitle} hint={copy.libraryEmptyHint}>{cta}</StateNotice>;
}

function ReadyList({ rows, copy, locale }: Readonly<{ rows: readonly SavedRouteRow[]; copy: Copy; locale: string }>) {
  if (rows.length === 0) return <EmptyLibrary copy={copy} />;
  return (
    <ul aria-label={copy.routeListLabel} className="m-0 grid list-none grid-cols-1 gap-5 p-0 sm:grid-cols-2 lg:grid-cols-3">
      {rows.map((row) => <LibraryCard key={row.id} row={row} copy={copy} locale={locale} />)}
    </ul>
  );
}

function SignedOutPrompt({ state, copy }: Readonly<{ state: Extract<LibraryState, { kind: "signedOut" }>; copy: Copy }>) {
  const action = state.onSignIn === undefined ? null : (
    <button type="button" onClick={state.onSignIn} className={cn(ACTION, "mt-2", ACTIVE_CTA)}>{copy.signInLabel}</button>
  );
  return <StateNotice state="empty" title={copy.signedOutTitle} hint={copy.signedOutHint}>{action}</StateNotice>;
}

function LibraryBody({ state, copy, locale }: Readonly<SavedRouteLibraryViewProps>) {
  if (state.kind === "loading") return <StateNotice state="loading" label={copy.libraryLoading} />;
  if (state.kind === "error") return <StateNotice state="error" title={copy.libraryErrorTitle} hint={copy.libraryErrorHint} retryLabel={copy.retryLabel} onRetry={state.onRetry} />;
  if (state.kind === "signedOut") return <SignedOutPrompt state={state} copy={copy} />;
  return <ReadyList rows={state.rows} copy={copy} locale={locale} />;
}

/* The shell already carries the way into a fresh chat (the sidebar's
 * `+ 新しい巡礼を相談` on desktop, the topbar `+` on mobile), so the journal
 * header is a pure title — the new-route invitation survives ONLY in the
 * empty library, where nothing else leads forward. */
function LibraryHead({ copy }: Readonly<{ copy: Copy }>) {
  return (
    <header className="flex items-center justify-between gap-3">
      <h1 id="saved-routes-heading" className="sr-only m-0 font-display text-[1.5rem] font-semibold leading-tight text-ink md:not-sr-only">{copy.routesTitle}</h1>
    </header>
  );
}

/* A `<section>`, not `<main>`: inside `_stage` the shell already owns the
 * page's one `main` landmark, and the h1's id keeps the section named. */
export function SavedRouteLibraryView(props: SavedRouteLibraryViewProps) {
  return (
    <section aria-labelledby="saved-routes-heading" className="mx-auto flex w-full max-w-[1024px] flex-col gap-4 px-4 py-6 sm:px-6">
      <LibraryHead copy={props.copy} />
      <LibraryBody {...props} />
    </section>
  );
}
