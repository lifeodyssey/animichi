/**
 * `SavedRouteTimetableView` — the calm, legible `/routes/$savedRouteId`
 * pilgrimage timetable. Pure props: the immutable view model, localized copy
 * and optional action callbacks; the route wrapper owns every read.
 *
 * The one law that shapes this surface: a leg's transit minutes and walk
 * minutes are separate facts. They render as two distinct, captioned figures
 * in every leg strip and in the totals — they are never summed into one
 * blurred duration anywhere in the view.
 */

import { Badge, StateNotice } from "../../components/ui/index";
import { cn } from "../../lib/utils";
import { minutesText } from "./copy";
import type { DirectoryCopy, SavedRouteTimetableData, TimetableLeg, TimetableStop } from "./lib/types";

export type SavedRouteTimetableViewProps = Readonly<{
  data: SavedRouteTimetableData;
  copy: DirectoryCopy;
  /** The walk mode for this route — a real href, so the handoff is an
   * ordinary navigation the browser can open, copy and restore. */
  walkHref?: string;
  dataState?: "ready" | "loading" | "error";
  onRetry?: () => void;
  className?: string;
}>;

function MinuteFigure({ minutes, unit, minutesUnit }: Readonly<{ minutes: number; unit: string; minutesUnit: string }>) {
  return (
    <span className="inline-flex items-baseline gap-1">
      <span className="text-caption text-ink-secondary">{unit}</span>
      <span className="tabular-nums text-body font-semibold text-ink">{minutes}</span>
      <span className="text-caption text-ink-secondary">{minutesUnit}</span>
    </span>
  );
}

/** One leg strip: transit and walk minutes side by side, each captioned.
 * A mode that contributes zero minutes is omitted from the strip rather than
 * zero-padded — the absence itself is the honest readout. */
export function LegStrip({ leg, copy, className }: Readonly<{ leg: TimetableLeg; copy: DirectoryCopy; className?: string }>) {
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-x-3 gap-y-1", className)}>
      {leg.transitMinutes > 0 ? <MinuteFigure minutes={leg.transitMinutes} unit={copy.transitUnit} minutesUnit={copy.minutesUnit} /> : null}
      {leg.transitMinutes > 0 && leg.walkMinutes > 0 ? <span aria-hidden="true" className="h-3 w-px bg-separator" /> : null}
      {leg.walkMinutes > 0 ? <MinuteFigure minutes={leg.walkMinutes} unit={copy.walkUnit} minutesUnit={copy.minutesUnit} /> : null}
    </span>
  );
}

function StopBangumiBadges({ titles }: Readonly<{ titles: readonly string[] }>) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {titles.map((title) => <Badge key={title} tone="inari" className="whitespace-normal text-left"><span lang="ja">{title}</span></Badge>)}
    </span>
  );
}

function StopDwell({ minutes, copy }: Readonly<{ minutes: number; copy: DirectoryCopy }>) {
  return (
    <span className="text-caption text-ink-secondary">
      {copy.dwellLabel} {minutesText(minutes, copy.minutesUnit)}
    </span>
  );
}

/* The stop's clock window sits before its dwell so the column reads as a
 * timeline: when you arrive, when you leave, then how long you stay. Both
 * facts, never one blurred into the other. */
function StopClockRange({ stop }: Readonly<{ stop: TimetableStop }>) {
  if (stop.arrive === undefined || stop.depart === undefined) return null;
  return <span className="tabular-nums text-caption font-medium text-ink-secondary">{stop.arrive}–{stop.depart}</span>;
}

function StopHeading({ stop, copy }: Readonly<{ stop: TimetableStop; copy: DirectoryCopy }>) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span className="tabular-nums text-caption font-semibold text-inari">{String(stop.stopIndex + 1)}</span>
      <span lang="ja" className="min-w-0 text-body font-semibold text-ink">{stop.name}</span>
      <StopClockRange stop={stop} />
      <StopDwell minutes={stop.dwellMinutes} copy={copy} />
    </div>
  );
}

/** A stop only repeats its work chip when the route has more than one work:
 * a single-work route already names that work once in the header. */
function stopTitlesOf(stop: TimetableStop, sharedTitle: string | undefined): readonly string[] {
  if (sharedTitle === undefined) return stop.bangumiTitles;
  return stop.bangumiTitles.filter((title) => title !== sharedTitle);
}

function TimetableStopRow({ stop, copy, sharedTitle }: Readonly<{ stop: TimetableStop; copy: DirectoryCopy; sharedTitle: string | undefined }>) {
  const titles = stopTitlesOf(stop, sharedTitle);
  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
      {stop.inboundLeg === undefined ? null : <LegStrip leg={stop.inboundLeg} copy={copy} />}
      <StopHeading stop={stop} copy={copy} />
      {titles.length === 0 ? null : <StopBangumiBadges titles={titles} />}
    </li>
  );
}

function TotalSeparator() {
  return <span aria-hidden="true" className="text-caption text-ink-secondary">·</span>;
}

function TotalsLegFigures({ data, copy }: Readonly<{ data: SavedRouteTimetableData; copy: DirectoryCopy }>) {
  return (
    <>
      {data.totalTransitMinutes > 0 ? <MinuteFigure minutes={data.totalTransitMinutes} unit={copy.transitUnit} minutesUnit={copy.minutesUnit} /> : null}
      {data.totalTransitMinutes > 0 && data.totalWalkMinutes > 0 ? <TotalSeparator /> : null}
      {data.totalWalkMinutes > 0 ? <MinuteFigure minutes={data.totalWalkMinutes} unit={copy.walkUnit} minutesUnit={copy.minutesUnit} /> : null}
    </>
  );
}

/** The totals read in one even rhythm: the same `·` joins transit, walk and
 * dwell — never a bar between two and bare space before the third. */
function TotalsFigures({ data, copy }: Readonly<{ data: SavedRouteTimetableData; copy: DirectoryCopy }>) {
  return (
    <>
      <TotalsLegFigures data={data} copy={copy} />
      {data.totalTransitMinutes > 0 || data.totalWalkMinutes > 0 ? <TotalSeparator /> : null}
      <span className="text-caption text-ink-secondary">{copy.dwellLabel} {minutesText(data.totalDwellMinutes, copy.minutesUnit)}</span>
    </>
  );
}

function TimetableTotals({ data, copy }: Readonly<{ data: SavedRouteTimetableData; copy: DirectoryCopy }>) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-hairline pt-3">
      <span className="text-caption font-semibold text-ink">{copy.totalLabel}</span>
      <TotalsFigures data={data} copy={copy} />
    </div>
  );
}

/* The walk CTA is a link, not a button: it navigates to another surface, and
 * a link is what navigation is. It wears the primary control's own classes so
 * the washi frame stays identical to the sibling buttons. */
const WALK_LINK_CLASS =
  "ui-tap v4-focus-ring inline-flex items-center justify-center gap-2 rounded-full bg-inari px-5 py-2 text-body font-medium text-on-inari no-underline"
  + " transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none hover:bg-inari-pressed active:bg-inari-pressed select-none";

function TimetableActions({ copy, walkHref }: Readonly<{ copy: DirectoryCopy; walkHref?: string | undefined }>) {
  if (walkHref === undefined) return null;
  return (
    <div className="flex flex-wrap gap-3">
      <a href={walkHref} className={WALK_LINK_CLASS}>{copy.openWalkLabel}</a>
    </div>
  );
}

function TimetableHeader({ data, copy }: Readonly<{ data: SavedRouteTimetableData; copy: DirectoryCopy }>) {
  return (
    <header className="flex flex-col gap-2">
      <h1 className="text-prose font-bold text-ink">{data.title}</h1>
      {data.bangumiTitles.length === 0 ? null : <StopBangumiBadges titles={data.bangumiTitles} />}
      <span className="tabular-nums text-caption text-ink-secondary">{copy.stopsCountLabel(data.stops.length)}</span>
    </header>
  );
}

function TimetableStates({ state, copy, onRetry }: Readonly<{ state: "loading" | "error"; copy: DirectoryCopy; onRetry?: (() => void) | undefined }>) {
  if (state === "loading") return <StateNotice state="loading" label={copy.loadingLabel} rows={6} />;
  return <StateNotice state="error" title={copy.errorTitle} hint={copy.errorHint} retryLabel={copy.retryLabel} onRetry={onRetry} />;
}

function TimetableStopList({ stops, copy, sharedTitle }: Readonly<{ stops: SavedRouteTimetableData["stops"]; copy: DirectoryCopy; sharedTitle: string | undefined }>) {
  return (
    <ol aria-label={copy.timetableHeading} className="flex flex-col divide-y divide-hairline">
      {stops.map((stop) => <TimetableStopRow key={stop.clusterId} stop={stop} copy={copy} sharedTitle={sharedTitle} />)}
    </ol>
  );
}

function TimetableContent({ data, copy }: Readonly<{ data: SavedRouteTimetableData; copy: DirectoryCopy }>) {
  const sharedTitle = data.bangumiTitles.length === 1 ? data.bangumiTitles[0] : undefined;
  return (
    <>
      <TimetableStopList stops={data.stops} copy={copy} sharedTitle={sharedTitle} />
      <TimetableTotals data={data} copy={copy} />
    </>
  );
}

function TimetableBody(props: SavedRouteTimetableViewProps) {
  const state = props.dataState ?? "ready";
  if (state !== "ready") return <TimetableStates state={state} copy={props.copy} onRetry={props.onRetry} />;
  if (props.data.stops.length === 0) return <StateNotice state="empty" title={props.copy.noPointsTitle} hint={props.copy.noPointsHint} />;
  return <TimetableContent data={props.data} copy={props.copy} />;
}

function TimetableColumn(props: SavedRouteTimetableViewProps) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 px-4 py-8 sm:px-6">
      <TimetableHeader data={props.data} copy={props.copy} />
      <TimetableBody {...props} />
      <TimetableActions copy={props.copy} walkHref={props.walkHref} />
    </div>
  );
}

export function SavedRouteTimetableView(props: SavedRouteTimetableViewProps) {
  return (
    <div className={cn("flex min-h-full w-full flex-col bg-washi text-ink", props.className)}>
      <TimetableColumn {...props} />
    </div>
  );
}
