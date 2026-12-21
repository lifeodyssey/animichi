/**
 * `SavedRouteLibraryView` — the `/routes` library of the visitor's saved
 * routes (FE-T3C), in the flat Kyoto-washi hairline language. Pure props:
 * the route boundary (`routes/routes/index.tsx`) owns the `useMyRoutes`
 * read and auth posture; this surface renders one of five states —
 * loading, error, empty, the signed-out prompt, or the list itself.
 *
 * Row contract: the Bangumi badges render full, untruncated names and wrap
 * cleanly at 375px; the stop count uses tabular figures; transit and walk
 * minutes stay separate and simply omit themselves when the wire carries
 * no leg data (never fabricated). Row actions are real links — the
 * timetable is client-side navigation, field mode is a plain href because
 * `/walk/$id` is delivered by the sibling FE-T3B ticket in this wave.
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
}

const ACTION = "ui-tap v4-focus-ring inline-flex items-center justify-center rounded-full border px-4 text-caption font-medium no-underline transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none";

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

/** A draft's primary action resumes the conversation it was drafted in,
 * mirroring the home card rule (`/chat?route=`); saved and completed rows
 * open the timetable and field mode. */
function DraftActions({ row, copy }: Readonly<{ row: SavedRouteRow; copy: Copy }>) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Link to="/chat" search={{ route: row.id }} className={cn(ACTION, "border-transparent bg-inari text-on-inari hover:bg-inari-pressed")}>{copy.resumeDraft}</Link>
    </div>
  );
}

function FiledActions({ row, copy }: Readonly<{ row: SavedRouteRow; copy: Copy }>) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Link to="/routes/$routeId" params={{ routeId: row.id }} className={cn(ACTION, "border-transparent bg-inari text-on-inari hover:bg-inari-pressed")}>{copy.openTimetable}</Link>
      <a href={`/walk/${row.id}`} className={cn(ACTION, "border-hairline bg-washi text-ink hover:bg-surface-subtle")}>{copy.openFieldMode}</a>
    </div>
  );
}

function RowActions({ row, copy }: Readonly<{ row: SavedRouteRow; copy: Copy }>) {
  if (rowIsDraft(row)) return <DraftActions row={row} copy={copy} />;
  return <FiledActions row={row} copy={copy} />;
}

function stageCopyKeyOf(status: SavedRouteRow["status"]): AccountCopyKey {
  if (status === "draft") return "stageDraft";
  return status === "completed" ? "stageCompleted" : "stageSaved";
}

function RowMeta({ row, copy, locale }: Readonly<{ row: SavedRouteRow; copy: Copy; locale: string }>) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-ink-secondary">
      <span className="tabular-nums">{`${String(row.stopCount)} ${copy.stopsUnit}`}</span>
      <DurationSplit row={row} copy={copy} />
      <span>{`${copy.updatedPrefix} ${formatUpdatedAt(row.updatedAt, locale)}`}</span>
      <Badge tone="neutral">{copy[stageCopyKeyOf(row.status)]}</Badge>
    </p>
  );
}

function RowSummary({ row, copy, locale }: Readonly<{ row: SavedRouteRow; copy: Copy; locale: string }>) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-body font-semibold text-ink">{row.title}</span>
      <BangumiBadges badges={row.bangumiBadges} />
      <RowMeta row={row} copy={copy} locale={locale} />
    </div>
  );
}

function LibraryRow({ row, copy, locale }: Readonly<{ row: SavedRouteRow; copy: Copy; locale: string }>) {
  return (
    <li className="flex flex-col gap-2 border-b border-hairline px-1 py-4 last:border-b-0">
      <RowSummary row={row} copy={copy} locale={locale} />
      <RowActions row={row} copy={copy} />
    </li>
  );
}

function EmptyLibrary({ copy }: Readonly<{ copy: Copy }>) {
  const cta = <Link to="/chat" className={cn(ACTION, "mt-2 border-transparent bg-inari text-on-inari hover:bg-inari-pressed")}>{copy.beginPilgrimage}</Link>;
  return <StateNotice state="empty" title={copy.libraryEmptyTitle} hint={copy.libraryEmptyHint}>{cta}</StateNotice>;
}

function ReadyList({ rows, copy, locale }: Readonly<{ rows: readonly SavedRouteRow[]; copy: Copy; locale: string }>) {
  if (rows.length === 0) return <EmptyLibrary copy={copy} />;
  return (
    <ul aria-label={copy.routesTitle} className="flex flex-col">
      {rows.map((row) => <LibraryRow key={row.id} row={row} copy={copy} locale={locale} />)}
    </ul>
  );
}

function SignedOutPrompt({ state, copy }: Readonly<{ state: Extract<LibraryState, { kind: "signedOut" }>; copy: Copy }>) {
  const action = state.onSignIn === undefined ? null : (
    <button type="button" onClick={state.onSignIn} className={cn(ACTION, "mt-2 border-transparent bg-inari text-on-inari hover:bg-inari-pressed")}>{copy.signInLabel}</button>
  );
  return <StateNotice state="empty" title={copy.signedOutTitle} hint={copy.signedOutHint}>{action}</StateNotice>;
}

function LibraryBody({ state, copy, locale }: SavedRouteLibraryViewProps) {
  if (state.kind === "loading") return <StateNotice state="loading" label={copy.libraryLoading} />;
  if (state.kind === "error") return <StateNotice state="error" title={copy.libraryErrorTitle} hint={copy.libraryErrorHint} retryLabel={copy.retryLabel} onRetry={state.onRetry} />;
  if (state.kind === "signedOut") return <SignedOutPrompt state={state} copy={copy} />;
  return <ReadyList rows={state.rows} copy={copy} locale={locale} />;
}

/* A `<section>`, not `<main>`: inside `_stage` the shell already owns the
 * page's one `main` landmark, and the h1's id keeps the section named. */
export function SavedRouteLibraryView(props: SavedRouteLibraryViewProps) {
  return (
    <section aria-labelledby="saved-routes-heading" className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6">
      <h1 id="saved-routes-heading" className="text-prose font-semibold text-ink">{props.copy.routesTitle}</h1>
      <LibraryBody {...props} />
    </section>
  );
}
