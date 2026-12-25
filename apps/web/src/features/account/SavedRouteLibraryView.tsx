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
import { SchematicCartography } from "../../components/ui/SchematicCartography";
import { StateNotice } from "../../components/ui/StateNotice";
import { cn } from "../../lib/utils";
import type { Locale } from "../../i18n/locales";
import type { AccountCopyKey } from "./copy";
import type { SavedRouteRow } from "./lib/saved-route-rows";
import { formatUpdatedAt } from "./lib/saved-route-rows";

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
const QUIET_CTA = "border-hairline bg-washi text-ink hover:bg-surface-subtle";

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

function CardCover({ row, copy }: Readonly<{ row: SavedRouteRow; copy: Copy }>) {
  return (
    <span className="relative block aspect-[16/10] w-full overflow-hidden rounded-t-[12px] bg-surface-subtle">
      <SchematicCartography markers={[]} labelSize={20} className="absolute inset-0 size-full" />
      <img src="/brand/torii.svg" alt="" width={40} height={40} className="absolute left-1/2 top-1/2 size-10 -translate-x-1/2 -translate-y-1/2 opacity-45" />
      <StatusTag row={row} copy={copy} />
    </span>
  );
}

function CardMeta({ row, copy, locale }: Readonly<{ row: SavedRouteRow; copy: Copy; locale: string }>) {
  return (
    <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-ink-secondary">
      <span className="tabular-nums">{`${String(row.stopCount)} ${copy.stopsUnit}`}</span>
      <DurationSplit row={row} copy={copy} />
      <span>{`${copy.updatedPrefix} ${formatUpdatedAt(row.updatedAt, locale)}`}</span>
    </p>
  );
}

function CardBody({ row, copy, locale }: Readonly<{ row: SavedRouteRow; copy: Copy; locale: string }>) {
  return (
    <span className="flex flex-col gap-1 px-3.5 pb-3.5 pt-2.5">
      <span className="min-w-0 truncate font-display text-[1.0625rem] font-semibold leading-snug text-ink">{row.title}</span>
      {row.bangumiBadges.length === 0 ? null : <span lang="ja" className="truncate text-caption text-ink-secondary">{row.bangumiBadges.map((badge) => badge.name).join("、")}</span>}
      <CardMeta row={row} copy={copy} locale={locale} />
    </span>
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

/* One quiet primary action on the page, and only while there is a journal
 * to add to — the empty library's own invitation already leads to `/chat`. */
function LibraryHead({ copy, hasRows }: Readonly<{ copy: Copy; hasRows: boolean }>) {
  return (
    <header className="flex items-center justify-between gap-3">
      <h1 id="saved-routes-heading" className="sr-only m-0 font-display text-[1.5rem] font-semibold leading-tight text-ink md:not-sr-only">{copy.routesTitle}</h1>
      {hasRows ? <Link to="/chat" className={cn(ACTION, "h-11", QUIET_CTA)}>{copy.newRouteCta}</Link> : null}
    </header>
  );
}

function hasJournalRows(state: LibraryState): boolean {
  return state.kind === "ready" && state.rows.length > 0;
}

/* A `<section>`, not `<main>`: inside `_stage` the shell already owns the
 * page's one `main` landmark, and the h1's id keeps the section named. */
export function SavedRouteLibraryView(props: SavedRouteLibraryViewProps) {
  return (
    <section aria-labelledby="saved-routes-heading" className="mx-auto flex w-full max-w-[1024px] flex-col gap-4 px-4 py-6 sm:px-6">
      <LibraryHead copy={props.copy} hasRows={hasJournalRows(props.state)} />
      <LibraryBody {...props} />
    </section>
  );
}
