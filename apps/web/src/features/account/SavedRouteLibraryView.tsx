/**
 * `SavedRouteLibraryView` — the `/routes` library of the visitor's saved
 * routes (FE-T3C), rebuilt 1:1 on the Ryugi `sec-2-routes-and-auth` artboard:
 * a Kyoto Washi reading column (`max-w-[760px]`), Kyoto Mincho headline,
 * `0.5px` single-axis hairline rows (zero nested cards), subdued status pills,
 * and one quiet primary CTA per row (the first active route carries the solid
 * vermilion emphasis, secondary rows an outline). Pure props: the route
 * boundary owns the `useMyRoutes` read and auth posture.
 */

import { Link } from "@tanstack/react-router";
import "../../components/ui/ui.css";
import { Badge } from "../../components/ui/Badge";
import { StateNotice } from "../../components/ui/StateNotice";
import { cn } from "../../lib/utils";
import type { Locale } from "../../i18n/locales";
import type { AccountCopyKey } from "./copy";
import type { SavedRouteRow } from "./lib/saved-route-rows";
import { formatUpdatedAt, rowIsDraft } from "./lib/saved-route-rows";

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
  /** Feature gates for surfaces sibling tasks are still building: `walkEnabled`
   * lights the `/walk/$id` field-mode anchor, `resumeDraftEnabled` lights the
   * `/chat?route=` draft-resume link. Both default OFF. */
  readonly walkEnabled?: boolean;
  readonly resumeDraftEnabled?: boolean;
}

const ACTION = "ui-tap v4-focus-ring inline-flex items-center justify-center rounded-full border px-4 text-caption font-medium no-underline transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none";
const ACTIVE_CTA = "border-transparent bg-inari text-on-inari hover:bg-inari-pressed";
const QUIET_CTA = "border-hairline bg-washi text-ink hover:bg-surface-subtle";
const QUIET_LINK = "v4-focus-ring inline-flex min-h-11 items-center rounded-full px-2 text-caption font-medium text-ink-secondary underline underline-offset-4 hover:text-ink";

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

function BangumiBadges({ badges }: Readonly<{ badges: SavedRouteRow["bangumiBadges"] }>) {
  if (badges.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {badges.map((badge) => <Badge key={badge.name} bangumiHue={badge.hue}><span lang="ja">{badge.name}</span></Badge>)}
    </div>
  );
}

function statusPillClass(status: SavedRouteRow["status"]): string {
  return status === "draft"
    ? "shrink-0 rounded-full bg-fox-soft px-2.5 py-0.5 text-caption font-semibold text-fox-ink"
    : "shrink-0 rounded-full bg-positive-soft px-2.5 py-0.5 text-caption font-semibold text-positive";
}

function stageCopyKeyOf(status: SavedRouteRow["status"]): AccountCopyKey {
  if (status === "draft") return "stageDraft";
  return status === "completed" ? "stageCompleted" : "stageSaved";
}

function RowMeta({ row, copy, locale }: Readonly<{ row: SavedRouteRow; copy: Copy; locale: string }>) {
  return (
    <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-ink-secondary">
      <span className="tabular-nums">{`${String(row.stopCount)} ${copy.stopsUnit}`}</span>
      <DurationSplit row={row} copy={copy} />
      <span>{`${copy.updatedPrefix} ${formatUpdatedAt(row.updatedAt, locale)}`}</span>
    </p>
  );
}

function RowTitleLine({ row, copy }: Readonly<{ row: SavedRouteRow; copy: Copy }>) {
  return <div className="flex items-start justify-between gap-3"><span className="min-w-0 font-display text-[1.0625rem] font-semibold leading-snug text-ink">{row.title}</span><span className={statusPillClass(row.status)}>{copy[stageCopyKeyOf(row.status)]}</span></div>;
}

function RowSummary({ row, copy, locale }: Readonly<{ row: SavedRouteRow; copy: Copy; locale: string }>) {
  return <div className="flex flex-col gap-1.5"><RowTitleLine row={row} copy={copy} /><BangumiBadges badges={row.bangumiBadges} /><RowMeta row={row} copy={copy} locale={locale} /></div>;
}

function DraftActions({ row, copy, emphasize, resumeDraftEnabled }: Readonly<{ row: SavedRouteRow; copy: Copy; emphasize: boolean; resumeDraftEnabled: boolean }>) {
  const timetable = <Link to="/routes/$routeId" params={{ routeId: row.id }} className={cn(ACTION, resumeDraftEnabled ? QUIET_CTA : emphasize ? ACTIVE_CTA : QUIET_CTA)}>{copy.openTimetable}</Link>;
  const resume = resumeDraftEnabled ? <Link to="/chat" search={{ route: row.id }} className={cn(ACTION, emphasize ? ACTIVE_CTA : QUIET_CTA)}>{copy.resumeDraft}</Link> : null;
  return <div className="flex flex-wrap items-center gap-2">{resume}{timetable}</div>;
}

function FiledActions({ row, copy, emphasize, walkEnabled }: Readonly<{ row: SavedRouteRow; copy: Copy; emphasize: boolean; walkEnabled: boolean }>) {
  const walk = walkEnabled ? <a href={`/walk/${encodeURIComponent(row.id)}`} className={QUIET_LINK}>{copy.openFieldMode}</a> : null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Link to="/routes/$routeId" params={{ routeId: row.id }} className={cn(ACTION, emphasize ? ACTIVE_CTA : QUIET_CTA)}>{copy.openTimetable}</Link>
      {walk}
    </div>
  );
}

function RowActions({ row, copy, emphasize, walkEnabled, resumeDraftEnabled }: Readonly<{ row: SavedRouteRow; copy: Copy; emphasize: boolean; walkEnabled: boolean; resumeDraftEnabled: boolean }>) {
  if (rowIsDraft(row)) return <DraftActions row={row} copy={copy} emphasize={emphasize} resumeDraftEnabled={resumeDraftEnabled} />;
  return <FiledActions row={row} copy={copy} emphasize={emphasize} walkEnabled={walkEnabled} />;
}

function LibraryRow({ row, index, copy, locale, walkEnabled, resumeDraftEnabled }: Readonly<{ row: SavedRouteRow; index: number; copy: Copy; locale: string; walkEnabled: boolean; resumeDraftEnabled: boolean }>) {
  return (
    <li className="flex flex-col gap-2.5 border-b-[length:var(--hairline)] border-separator px-0.5 py-4 last:border-b-0">
      <RowSummary row={row} copy={copy} locale={locale} />
      <RowActions row={row} copy={copy} emphasize={index === 0} walkEnabled={walkEnabled} resumeDraftEnabled={resumeDraftEnabled} />
    </li>
  );
}

function EmptyLibrary({ copy }: Readonly<{ copy: Copy }>) {
  const cta = <Link to="/chat" className={cn(ACTION, "mt-2", ACTIVE_CTA)}>{copy.beginPilgrimage}</Link>;
  return <StateNotice state="empty" title={copy.libraryEmptyTitle} hint={copy.libraryEmptyHint}>{cta}</StateNotice>;
}

function ReadyList({ rows, copy, locale, walkEnabled, resumeDraftEnabled }: Readonly<{ rows: readonly SavedRouteRow[]; copy: Copy; locale: string; walkEnabled: boolean; resumeDraftEnabled: boolean }>) {
  if (rows.length === 0) return <EmptyLibrary copy={copy} />;
  return (
    <ul aria-label={copy.routeListLabel} className="m-0 flex list-none flex-col border-t-[length:var(--hairline)] border-separator p-0">
      {rows.map((row, index) => <LibraryRow key={row.id} row={row} index={index} copy={copy} locale={locale} walkEnabled={walkEnabled} resumeDraftEnabled={resumeDraftEnabled} />)}
    </ul>
  );
}

function SignedOutPrompt({ state, copy }: Readonly<{ state: Extract<LibraryState, { kind: "signedOut" }>; copy: Copy }>) {
  const action = state.onSignIn === undefined ? null : (
    <button type="button" onClick={state.onSignIn} className={cn(ACTION, "mt-2", ACTIVE_CTA)}>{copy.signInLabel}</button>
  );
  return <StateNotice state="empty" title={copy.signedOutTitle} hint={copy.signedOutHint}>{action}</StateNotice>;
}

function LibraryBody({ state, copy, locale, walkEnabled, resumeDraftEnabled }: Readonly<SavedRouteLibraryViewProps & { walkEnabled: boolean; resumeDraftEnabled: boolean }>) {
  if (state.kind === "loading") return <StateNotice state="loading" label={copy.libraryLoading} />;
  if (state.kind === "error") return <StateNotice state="error" title={copy.libraryErrorTitle} hint={copy.libraryErrorHint} retryLabel={copy.retryLabel} onRetry={state.onRetry} />;
  if (state.kind === "signedOut") return <SignedOutPrompt state={state} copy={copy} />;
  return <ReadyList rows={state.rows} copy={copy} locale={locale} walkEnabled={walkEnabled} resumeDraftEnabled={resumeDraftEnabled} />;
}

function LibraryHead({ copy }: Readonly<{ copy: Copy }>) {
  return (
    <header className="flex items-center justify-between gap-3">
      <h1 id="saved-routes-heading" className="sr-only m-0 font-display text-[1.5rem] font-semibold leading-tight text-ink md:not-sr-only">{copy.routesTitle}</h1>
      <Link to="/chat" className={cn(ACTION, "h-11", QUIET_CTA)}>{copy.newRouteCta}</Link>
    </header>
  );
}

/* A `<section>`, not `<main>`: inside `_stage` the shell already owns the
 * page's one `main` landmark, and the h1's id keeps the section named. */
export function SavedRouteLibraryView(props: SavedRouteLibraryViewProps) {
  const walkEnabled = props.walkEnabled ?? false;
  const resumeDraftEnabled = props.resumeDraftEnabled ?? false;
  return (
    <section aria-labelledby="saved-routes-heading" className="mx-auto flex w-full max-w-[760px] flex-col gap-4 px-4 py-6 sm:px-6">
      <LibraryHead copy={props.copy} />
      <LibraryBody {...props} walkEnabled={walkEnabled} resumeDraftEnabled={resumeDraftEnabled} />
    </section>
  );
}
