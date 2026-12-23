/**
 * `SavedRouteTimetableView` — the calm, legible `/routes/$savedRouteId`
 * pilgrimage timetable, rebuilt 1:1 on the Ryugi `d-flow-3-shiori-anime` /
 * `m-flow-3-shiori` artboards: on desktop a `452px` Kyoto-paper timetable
 * column beside a fluid live route map with the floating 9:16 EXIF-stripped
 * share card; on mobile/tablet a compact `112px` route map strip above the
 * hairline tabular rows and the two-button action bar.
 *
 * The one law that shapes this surface: a leg's transit minutes and walk
 * minutes are separate facts. They render as two distinct, captioned figures
 * in every leg strip and in the totals — they are never summed into one
 * blurred duration anywhere in the view.
 */

import type { ReactNode } from "react";
import { Badge, StateNotice } from "../../components/ui/index";
import { SchematicCartography } from "../../components/ui/SchematicCartography";
import "./directory.css";
import { cn } from "../../lib/utils";
import { HueAccent, hueStyle } from "./HueAccent";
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
  /** Primary Bangumi hue for the dynamic OKLCH theme. */
  hueDegrees?: number;
  /** Host-provided live route overview map (single MapSurfacePort). */
  mapSlot?: ReactNode;
  /** Direct 9:16 canvas export wired by the host. */
  onExportShare?: () => void;
  exportState?: "idle" | "exporting" | "exported";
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

/** One leg strip: transit and walk minutes side by side, each captioned. */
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
  return <span className="text-caption text-ink-secondary">{copy.dwellLabel} {minutesText(minutes, copy.minutesUnit)}</span>;
}

function StopClockRange({ stop }: Readonly<{ stop: TimetableStop }>) {
  if (stop.arrive === undefined || stop.depart === undefined) return null;
  return <span className="tabular-nums text-caption font-medium text-ink-secondary">{stop.arrive}–{stop.depart}</span>;
}

function stopClockText(stop: TimetableStop): string {
  return stop.arrive ?? "--:--";
}

function firstUnvisitedIndex(data: SavedRouteTimetableData): number {
  return data.stops.findIndex((stop) => stop.visited !== true);
}

function statusOfStop(stop: TimetableStop, index: number, data: SavedRouteTimetableData): "visited" | "next" | "planned" {
  if (data.status === "completed" || stop.visited === true) return "visited";
  if (data.status === "draft") return "planned";
  return index === firstUnvisitedIndex(data) ? "next" : "planned";
}

function hasVisitedStop(data: SavedRouteTimetableData): boolean {
  return data.status === "completed" || data.stops.some((stop) => stop.visited === true);
}

function statusTextOf(status: "visited" | "next" | "planned", copy: DirectoryCopy): string {
  if (status === "visited") return copy.statusVisited;
  return status === "next" ? copy.statusNext : copy.statusPlanned;
}

function statusToneOf(status: "visited" | "next" | "planned"): string {
  if (status === "visited") return "text-positive";
  return status === "next" ? "text-inari" : "text-ink-secondary";
}

function StepBadge({ status, index }: Readonly<{ status: "visited" | "next" | "planned"; index: number }>) {
  const tone = status === "visited" ? "bg-positive text-on-positive" : status === "next" ? "bg-inari text-on-inari" : "bg-surface-subtle text-ink";
  return <span className={cn("grid size-6 shrink-0 place-items-center rounded-full text-caption font-semibold tabular-nums", tone)}>{status === "visited" ? "✓" : String(index + 1)}</span>;
}

function stopMetaOf(stop: TimetableStop, copy: DirectoryCopy) {
  const episode = stop.episode === undefined ? null : <span>{copy.episodeLabel(stop.episode)}</span>;
  const leg = stop.inboundLeg === undefined ? null : <LegStrip leg={stop.inboundLeg} copy={copy} />;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-ink-secondary">
      {episode}<span className="hidden lg:inline-flex"><StopClockRange stop={stop} /><StopDwell minutes={stop.dwellMinutes} copy={copy} /></span>{leg}
    </span>
  );
}

function stopExtraTitles(stop: TimetableStop, sharedTitle: string | undefined): readonly string[] {
  if (sharedTitle === undefined) return stop.bangumiTitles;
  return stop.bangumiTitles.filter((title) => title !== sharedTitle);
}

function StopTitleBlock({ stop, copy, sharedTitle }: Readonly<{ stop: TimetableStop; copy: DirectoryCopy; sharedTitle?: string }>) {
  const extra = stopExtraTitles(stop, sharedTitle);
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span lang="ja" className="min-w-0 truncate text-body font-semibold text-ink">{stop.name}</span>{stopMetaOf(stop, copy)}
      {extra.length === 0 ? null : <StopBangumiBadges titles={extra} />}
    </span>
  );
}

function StopRowTrailing({ status, copy, walkHref }: Readonly<{ status: "visited" | "next" | "planned"; copy: DirectoryCopy; walkHref?: string }>) {
  if (status === "next" && walkHref !== undefined) {
    return <a href={walkHref} className="ui-tap v4-focus-ring inline-flex h-9 shrink-0 items-center gap-1 rounded-[8px] bg-inari px-3 text-caption font-semibold text-on-inari no-underline hover:bg-inari-pressed">{copy.walkNowLabel}<span aria-hidden="true">→</span></a>;
  }
  return <span className={cn("shrink-0 whitespace-nowrap text-caption font-semibold", statusToneOf(status))}>{statusTextOf(status, copy)}</span>;
}

function StopClockCell({ stop, active }: Readonly<{ stop: TimetableStop; active: boolean }>) {
  return <span className={cn("tabular-nums text-caption font-bold", active ? "text-inari" : "text-ink-secondary")}>{stopClockText(stop)}</span>;
}

function StopRowTrailingSlot({ status, copy, walkHref }: Readonly<{ status: "visited" | "next" | "planned"; copy: DirectoryCopy; walkHref?: string }>) {
  return (
    <span className="inline-flex">
      <span className="hidden lg:inline-flex"><StopRowTrailing status={status} copy={copy} /></span>
      <span className="inline-flex lg:hidden"><StopRowTrailing status={status} copy={copy} walkHref={walkHref} /></span>
    </span>
  );
}

function StopRowCells({ stop, index, status, active, copy, walkHref, sharedTitle }: Readonly<{ stop: TimetableStop; index: number; status: "visited" | "next" | "planned"; active: boolean; copy: DirectoryCopy; walkHref?: string; sharedTitle?: string }>) {
  return (
    <><StopClockCell stop={stop} active={active} /><span className="lg:hidden"><StepBadge status={status} index={index} /></span>
      <StopTitleBlock stop={stop} copy={copy} sharedTitle={sharedTitle} /><StopRowTrailingSlot status={status} copy={copy} walkHref={walkHref} /></>
  );
}

function TimetableStopRow({ stop, index, data, copy, walkHref, sharedTitle }: Readonly<{ stop: TimetableStop; index: number; data: SavedRouteTimetableData; copy: DirectoryCopy; walkHref?: string; sharedTitle?: string }>) {
  const status = statusOfStop(stop, index, data);
  const active = status === "next";
  return (
    <li className={cn("grid grid-cols-[46px_26px_minmax(0,1fr)_auto] items-center gap-2 border-b-[length:var(--hairline)] border-separator py-2 lg:grid-cols-[48px_minmax(0,1fr)_auto] lg:gap-3 lg:py-2.5", active ? "-mx-2.5 rounded-[10px] border-b-transparent bg-inari-soft px-2.5 py-2" : "")}>
      <StopRowCells stop={stop} index={index} status={status} active={active} copy={copy} walkHref={walkHref} sharedTitle={sharedTitle} />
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
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t-[length:var(--hairline)] border-separator pt-3">
      <span className="text-caption font-semibold text-ink">{copy.totalLabel}</span>
      <TotalsFigures data={data} copy={copy} />
    </div>
  );
}

function TimetableStates({ state, copy, onRetry }: Readonly<{ state: "loading" | "error"; copy: DirectoryCopy; onRetry?: (() => void) | undefined }>) {
  if (state === "loading") return <StateNotice state="loading" label={copy.loadingLabel} rows={6} />;
  return <StateNotice state="error" title={copy.errorTitle} hint={copy.errorHint} retryLabel={copy.retryLabel} onRetry={onRetry} />;
}

function TimetableStopList({ data, copy, walkHref }: Readonly<{ data: SavedRouteTimetableData; copy: DirectoryCopy; walkHref?: string }>) {
  const sharedTitle = data.bangumiTitles.length === 1 ? data.bangumiTitles[0] : undefined;
  return (
    <ol aria-label={copy.timetableHeading} className="m-0 flex list-none flex-col p-0">
      {data.stops.map((stop, index) => <TimetableStopRow key={stop.clusterId} stop={stop} index={index} data={data} copy={copy} walkHref={walkHref} sharedTitle={sharedTitle} />)}
    </ol>
  );
}

function TimetableContent({ data, copy, walkHref }: Readonly<{ data: SavedRouteTimetableData; copy: DirectoryCopy; walkHref?: string }>) {
  return (
    <>
      <TimetableStopList data={data} copy={copy} walkHref={walkHref} />
      <TimetableTotals data={data} copy={copy} />
    </>
  );
}

function TimetableBody(props: SavedRouteTimetableViewProps) {
  const state = props.dataState ?? "ready";
  if (state !== "ready") return <TimetableStates state={state} copy={props.copy} onRetry={props.onRetry} />;
  if (props.data.stops.length === 0) return <StateNotice state="empty" title={props.copy.noPointsTitle} hint={props.copy.noPointsHint} />;
  return <TimetableContent data={props.data} copy={props.copy} walkHref={props.walkHref} />;
}

function RouteHeader({ data, copy, hueDegrees }: Readonly<{ data: SavedRouteTimetableData; copy: DirectoryCopy; hueDegrees?: number }>) {
  return (
    <header className="flex flex-col gap-1.5 border-b-[length:var(--hairline)] border-separator px-4 pb-2.5 pt-3 lg:col-start-1 lg:row-start-1 lg:px-5 lg:pb-3 lg:pt-4">
      <span className="flex items-center gap-2 text-caption font-semibold text-inari"><HueAccent hueDegrees={hueDegrees ?? 28} />{copy.timetableRouteTheme}</span>
      <h1 className="m-0 font-display text-[1.375rem] font-semibold leading-snug text-ink">{data.title}</h1>
      <div className="flex flex-wrap items-center gap-2"><span className="tabular-nums text-caption text-ink-secondary">{copy.stopsCountLabel(data.stops.length)}</span>{data.bangumiTitles.length === 0 ? null : <StopBangumiBadges titles={data.bangumiTitles} />}</div>
    </header>
  );
}

function StopLine({ stop }: Readonly<{ stop: TimetableStop }>) {
  const clock = stop.arrive ?? "--:--";
  return <div className="flex justify-between gap-3"><span className="min-w-0 truncate">{`${clock} ${stop.name}`}</span><span aria-hidden="true" className="shrink-0 text-ink-secondary">→</span></div>;
}

function ShareHanko({ copy }: Readonly<{ copy: DirectoryCopy }>) {
  return <span className="shrink-0 -rotate-6 whitespace-nowrap rounded-[8px] border-2 border-hanko px-2.5 py-1 text-center font-display text-caption font-semibold leading-tight text-hanko">{copy.shareCardHanko}</span>;
}

function shareDateText(): string {
  const now = new Date();
  return `${String(now.getFullYear())}.${String(now.getMonth() + 1).padStart(2, "0")}.${String(now.getDate()).padStart(2, "0")}`;
}

function SharePhoto({ data }: Readonly<{ data: SavedRouteTimetableData }>) {
  const source = data.coverPhotoUrl;
  return (
    <div className="photo-frame relative h-[200px] w-full overflow-hidden rounded-[4px] bg-surface-subtle">
      {source === undefined || source === "" ? <img src="/brand/torii.svg" alt="" width={34} height={34} className="absolute left-1/2 top-1/2 size-9 -translate-x-1/2 -translate-y-1/2 opacity-60" /> : <img src={source} alt="" className="block size-full object-cover" />}
    </div>
  );
}

function ShareDateLine({ data, copy }: Readonly<{ data: SavedRouteTimetableData; copy: DirectoryCopy }>) {
  return <p className="m-0 mt-1 text-caption tabular-nums text-ink-secondary">{`${shareDateText()} · ${copy.stopsCountLabel(data.stops.length)}`}</p>;
}

function ShareHead({ data, copy }: Readonly<{ data: SavedRouteTimetableData; copy: DirectoryCopy }>) {
  const visited = hasVisitedStop(data);
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0"><h2 className="m-0 text-balance break-keep font-display text-lg font-semibold leading-snug text-ink">{data.title}</h2><ShareDateLine data={data} copy={copy} /></div>
      {visited ? <ShareHanko copy={copy} /> : null}
    </div>
  );
}

function ShareStops({ stops }: Readonly<{ stops: readonly TimetableStop[] }>) {
  return (
    <div className="flex flex-col gap-1 border-t-[length:var(--hairline)] border-separator pt-2.5 text-caption text-ink">
      {stops.slice(0, 4).map((stop) => <StopLine key={stop.clusterId} stop={stop} />)}
    </div>
  );
}

function SharePrivacy({ copy, onExportShare }: Readonly<{ copy: DirectoryCopy; onExportShare?: () => void }>) {
  return (
    <div className="flex items-center justify-between gap-2 border-t-[length:var(--hairline)] border-separator pt-2.5 text-caption font-semibold text-positive">
      <span className="min-w-0 truncate">{copy.exifStrippedLabel}</span>
      {onExportShare === undefined ? null : <button type="button" onClick={onExportShare} className="ui-tap v4-focus-ring inline-flex shrink-0 items-center rounded-[8px] border border-hairline bg-surface px-2.5 text-caption font-semibold text-ink">{copy.exportShortLabel}</button>}
    </div>
  );
}

function ShareCardPreview(props: SavedRouteTimetableViewProps) {
  return (
    <article aria-label={props.copy.sharePreviewLabel} className="hidden lg:absolute lg:right-10 lg:top-1/2 lg:flex lg:w-[356px] lg:-translate-y-1/2 lg:flex-col lg:gap-3 lg:rounded-[18px] lg:bg-surface lg:p-4 lg:text-ink lg:shadow-postcard">
      <SharePhoto data={props.data} /><ShareHead data={props.data} copy={props.copy} /><ShareStops stops={props.data.stops} />
      <SharePrivacy copy={props.copy} onExportShare={props.onExportShare} />
    </article>
  );
}

const STATIC_ROUTE_MARKERS = [
  { x: 0.18, y: 0.72, label: "1" },
  { x: 0.58, y: 0.48, label: "2" },
  { x: 0.86, y: 0.28, label: "3" },
] as const;

function StaticRoutePin({ marker, active }: Readonly<{ marker: (typeof STATIC_ROUTE_MARKERS)[number]; active: boolean }>) {
  return (
    <span style={{ left: `${String(marker.x * 100)}%`, top: `${String(marker.y * 100)}%` }} className={cn("absolute grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border text-caption font-bold tabular-nums shadow-[var(--map-contact-shadow)]", active ? "border-surface bg-inari text-on-inari" : "border-ink bg-surface text-ink")}>
      {marker.label}
    </span>
  );
}

function StaticRoutePins() {
  return <>{STATIC_ROUTE_MARKERS.map((marker, index) => <StaticRoutePin key={marker.label} marker={marker} active={index === 1} />)}</>;
}

function StaticRouteMap({ copy }: Readonly<{ copy: DirectoryCopy }>) {
  return (
    <div aria-hidden="true" className="absolute inset-0 overflow-hidden bg-surface-subtle">
      <SchematicCartography markers={STATIC_ROUTE_MARKERS} labelSize={22} /><StaticRoutePins />
      <span className="absolute left-3 top-3 rounded-full bg-surface/90 px-2.5 py-1 text-caption font-semibold text-ink shadow-bar">{copy.mapStripLabel}</span>
    </div>
  );
}

function RouteMapStage(props: SavedRouteTimetableViewProps) {
  return (
    <div className="relative mx-4 h-[172px] shrink-0 overflow-hidden rounded-[12px] photo-frame bg-surface-subtle lg:col-start-2 lg:row-span-3 lg:row-start-1 lg:mx-0 lg:h-auto lg:min-h-0 lg:rounded-none">
      {props.mapSlot ?? <StaticRouteMap copy={props.copy} />}
      <ShareCardPreview {...props} />
    </div>
  );
}

function RouteActions(props: SavedRouteTimetableViewProps) {
  const exportLabel = props.exportState === "exporting" ? props.copy.exportingShareLabel : props.exportState === "exported" ? props.copy.exportedShareLabel : props.copy.exportShareLabel;
  return (
    <footer className="flex items-center gap-2.5 border-t-[length:var(--hairline)] border-separator px-4 py-3 lg:col-start-1 lg:row-start-3 lg:px-5">
      {props.walkHref === undefined ? null : <a href={props.walkHref} className="ui-tap v4-focus-ring inline-flex h-11 flex-1 items-center justify-center rounded-[11px] border border-hairline bg-surface-subtle px-3 text-caption font-semibold text-ink no-underline hover:bg-fill">{props.copy.openWalkLabel}</a>}
      <button type="button" onClick={props.onExportShare} className="ui-tap v4-focus-ring inline-flex h-11 flex-1 items-center justify-center rounded-[11px] border-0 bg-inari px-3 text-caption font-semibold text-on-inari hover:bg-inari-pressed">{exportLabel}</button>
    </footer>
  );
}

function RouteBody(props: SavedRouteTimetableViewProps) {
  return (
    <div className="min-w-0 px-4 py-3 lg:col-start-1 lg:row-start-2 lg:min-h-0 lg:overflow-y-auto lg:px-5">
      <TimetableBody {...props} />
    </div>
  );
}

function RouteGrid({ props, hue }: Readonly<{ props: SavedRouteTimetableViewProps; hue: number }>) {
  return (
    <div data-anime={props.data.bangumiId ?? "route"} style={hueStyle(hue)} className={cn("bangumi-hue-surface grid min-h-full w-full grid-cols-1 bg-washi text-ink lg:h-[100dvh] lg:grid-cols-[452px_minmax(0,1fr)] lg:grid-rows-[auto_minmax(0,1fr)_auto]", props.className)}>
      <RouteHeader data={props.data} copy={props.copy} hueDegrees={hue} /><RouteMapStage {...props} /><RouteBody {...props} /><RouteActions {...props} />
    </div>
  );
}

export function SavedRouteTimetableView(props: SavedRouteTimetableViewProps) {
  return <RouteGrid props={props} hue={props.hueDegrees ?? 28} />;
}
