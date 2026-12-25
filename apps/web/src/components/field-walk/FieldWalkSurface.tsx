/**
 * `FieldWalkSurface` — the `/walk/$id` field posture in four elements: the
 * full-bleed anime ↔ reality split hero with its floating glass bar, the
 * calm title-and-hanko stage, ONE action row (the emerald `ここに来た`
 * primary, the `次へ →` next-stop handoff and the two quiet icon buttons for
 * photo and 9:16 share) and the borderless bottom stop scrubber — all
 * fitting above the fold of a 320×568 field phone. No banners, no boxes:
 * connectivity reads as one calm dot, never an orange alarm.
 */

import type { ChangeEvent, ReactNode, RefObject } from "react";
import type { Point } from "@animichi/contract";
import { Badge } from "../ui/Badge";
import { StateNotice } from "../ui/StateNotice";
import type { ItinerarySessionView, PointClusterView } from "../../features/itinerary-session/contract";
import type { PointPostcardCompareLabels } from "../../features/pilgrimage-stage/PointPostcardCompare";
import { compareLabels } from "../../features/pilgrimage-stage/stories-copy";
import { cn } from "../../lib/utils";
import "./walk-frame.css";
import { WalkHero } from "./WalkHero";
import type { WalkConnectivity, WalkGeo, WalkSurfaceState } from "./lib/walk-state";
import { clusterDistanceMeters, connectivityOffline, pointStamp, selectedCluster, walkProgress, withinArrival } from "./lib/walk-state";
import type { WalkLocale } from "./lib/walk-copy";
import { offlinePillText, proximityText, walkCopy, walkProgressText } from "./lib/walk-copy";

export interface WalkSurfaceHandlers {
  readonly onSelectStop: (pointId: string) => void;
  readonly onCheckIn: (pointId: string) => void;
  readonly onShare: (pointId: string) => void;
  readonly onRetry: () => void;
  readonly onPhotoPicked: (file: File) => void;
}

export interface FieldWalkSurfaceProps {
  readonly view: ItinerarySessionView;
  readonly walk: WalkSurfaceState;
  readonly locale: WalkLocale;
  readonly handlers: WalkSurfaceHandlers;
  readonly photoInputRef: RefObject<HTMLInputElement | null>;
  readonly backHref?: string;
  readonly className?: string;
}

function compareLabelsFor(locale: WalkLocale): PointPostcardCompareLabels {
  return compareLabels(locale);
}

/* The connectivity fact reads as a single calm dot — a field tool trusts
 * its offline outbox, so disconnection is information, never an alarm. */
function ConnectivityPill({ connectivity, locale }: Readonly<{ connectivity: WalkConnectivity; locale: WalkLocale }>) {
  const offline = connectivityOffline(connectivity);
  const text = offline ? offlinePillText(connectivity.pendingOutboxCount, locale) : walkCopy("onlineLabel", locale);
  const shown = connectivity.syncing ? `${text} · ${walkCopy("syncingLabel", locale)}` : text;
  return (
    <span aria-label={walkCopy("connectivityPillLabel", locale)} className="inline-flex min-w-0 items-center gap-1.5 text-caption font-medium text-ink-secondary">
      <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", offline ? "bg-ink-secondary" : "bg-positive")} /><span className="truncate">{shown}</span>
    </span>
  );
}

function ProximityBadge({ geo, cluster, locale }: Readonly<{ geo: WalkGeo; cluster: PointClusterView | undefined; locale: WalkLocale }>) {
  if (cluster === undefined) return null;
  const distance = clusterDistanceMeters(geo, cluster);
  if (distance === undefined) return null;
  const text = proximityText(distance, withinArrival(distance), locale);
  return <Badge tone={withinArrival(distance) ? "positive" : "neutral"}>{text}</Badge>;
}

function StatusStrip({ walk, cluster, locale, offlineQueued, queueLabel }: Readonly<{ walk: WalkSurfaceState; cluster: PointClusterView | undefined; locale: WalkLocale; offlineQueued: boolean; queueLabel: string }>) {
  return (
    <div data-walk-status="" className="flex min-w-0 flex-nowrap items-center gap-2 overflow-hidden whitespace-nowrap">
      <ConnectivityPill connectivity={walk.connectivity} locale={locale} /><ProximityBadge geo={walk.geo} cluster={cluster} locale={locale} />
      {offlineQueued ? <span className="sr-only">{queueLabel}</span> : null}
    </div>
  );
}

function episodeLine(point: Point, locale: WalkLocale): string | undefined {
  const title = point.title?.trim() ?? "";
  const episode = point.episode === undefined ? "" : walkCopy("episodePrefix", locale).replace("{ep}", String(point.episode));
  const line = [title, episode].filter((part) => part !== "").join(" ");
  return line === "" ? undefined : line;
}

function StopTitle({ point, locale }: Readonly<{ point: Point; locale: WalkLocale }>) {
  const episode = episodeLine(point, locale);
  return (
    <div className="min-w-0 max-w-[calc(100%-92px)]">
      <h1 lang="ja" className="m-0 font-display text-2xl font-semibold leading-[1.28] text-ink">{point.name}</h1>
      {episode === undefined ? null : <p className="m-0 mt-1 text-caption leading-relaxed text-ink-secondary">{episode}</p>}
    </div>
  );
}

function stampDateText(): string {
  const now = new Date();
  return `${String(now.getMonth() + 1).padStart(2, "0")}.${String(now.getDate()).padStart(2, "0")}`;
}

function HankoBox({ checkedIn, label }: Readonly<{ checkedIn: boolean; label: string }>) {
  if (!checkedIn) return <span aria-hidden="true" className="block size-[78px] shrink-0 -rotate-7 rounded-[10px] border-2 border-dashed border-hairline" />;
  return (
    <span role="img" aria-label={label} className="flex size-[78px] shrink-0 -rotate-7 flex-col items-center justify-center rounded-[10px] border-[2.2px] border-hanko font-display text-hanko mix-blend-multiply">
      <span lang="ja" className="text-caption font-semibold leading-[1.15]">あにみち</span>
      <strong lang="ja" className="my-0.5 border-y border-current py-0.5 text-body leading-tight">巡礼済</strong>
      <span className="text-caption font-semibold tabular-nums leading-[1.15]">{stampDateText()}</span>
    </span>
  );
}

function ArrivePrimary({ point, handler, label, arriveLabel }: Readonly<{ point: Point; handler: (pointId: string) => void; label: string; arriveLabel: string }>) {
  return (
    <button type="button" aria-label={label} onClick={() => { handler(point.id); }} data-walk-arrive="ready" className="ui-tap v4-focus-ring inline-flex h-11 min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-[11px] border-0 bg-positive px-3 text-caption font-semibold text-on-positive transition-colors duration-[var(--dur-press)] ease-[var(--ease-out)] motion-reduce:transition-none">
      <span aria-hidden="true">✓</span><span>{arriveLabel}</span>
    </button>
  );
}

function ArriveDone({ text }: Readonly<{ text: string }>) {
  return <span data-walk-arrive="done" className="inline-flex h-11 min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-[11px] bg-positive px-3 text-caption font-semibold text-on-positive">{text}</span>;
}

function NextStopButton({ next, onSelect, locale }: Readonly<{ next: PointClusterView; onSelect: (pointId: string) => void; locale: WalkLocale }>) {
  return (
    <button type="button" aria-label={next.anchorPoint.name} onClick={() => { onSelect(next.anchorPoint.id); }} className="ui-tap v4-focus-ring inline-flex h-11 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[11px] border border-hairline bg-surface-subtle px-3 text-caption font-semibold text-ink hover:bg-fill">
      <span>{walkCopy("nextStopLabel", locale)}</span><span aria-hidden="true">→</span>
    </button>
  );
}

function CameraGlyph() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 6.5h3l1.5-2h6l1.5 2h3v10h-15z" /><circle cx="10" cy="11" r="3" />
    </svg>
  );
}

function PhotoButton({ locale, inputRef, hasPhoto }: Readonly<{ locale: WalkLocale; inputRef: RefObject<HTMLInputElement | null>; hasPhoto: boolean }>) {
  const label = hasPhoto ? walkCopy("replaceFieldPhotoLabel", locale) : walkCopy("addFieldPhotoLabel", locale);
  return (
    <button type="button" aria-label={label} onClick={() => { inputRef.current?.click(); }} className="ui-tap-icon v4-focus-ring inline-flex items-center justify-center rounded-[11px] border border-hairline bg-washi text-ink hover:bg-surface-subtle">
      <CameraGlyph /><span className="sr-only">{label}</span>
    </button>
  );
}

function ShareGlyph() {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 13V3m0 0L6.5 6.5M10 3l3.5 3.5" /><path d="M4 11v5a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 16 16v-5" />
    </svg>
  );
}

function ShareButton({ sharing, label, onShare }: Readonly<{ sharing: boolean; label: string; onShare: () => void }>) {
  return (
    <button type="button" aria-label={label} disabled={sharing} onClick={onShare} className="ui-tap-icon v4-focus-ring inline-flex items-center justify-center rounded-[11px] border border-hairline bg-washi text-ink hover:bg-surface-subtle disabled:opacity-50">
      <ShareGlyph />
    </button>
  );
}

function arrivePrimaryOf(point: Point, checkedIn: boolean, labels: PointPostcardCompareLabels, locale: WalkLocale, onCheckIn: (pointId: string) => void) {
  if (checkedIn) return <ArriveDone text={walkCopy("arrivedLabel", locale)} />;
  return <ArrivePrimary point={point} handler={onCheckIn} label={labels.checkInLabel} arriveLabel={walkCopy("arriveLabel", locale)} />;
}

function ActionRow({ point, checkedIn, labels, locale, walk, inputRef, onCheckIn, onShare, nextCluster, onSelectStop }: Readonly<{ point: Point; checkedIn: boolean; labels: PointPostcardCompareLabels; locale: WalkLocale; walk: WalkSurfaceState; inputRef: RefObject<HTMLInputElement | null>; onCheckIn: (pointId: string) => void; onShare: (pointId: string) => void; nextCluster: PointClusterView | undefined; onSelectStop: (pointId: string) => void }>) {
  const secondary = nextCluster === undefined ? null : <NextStopButton next={nextCluster} onSelect={onSelectStop} locale={locale} />;
  return (
    <div className="flex items-center gap-2">
      {arrivePrimaryOf(point, checkedIn, labels, locale, onCheckIn)}{secondary}
      <PhotoButton locale={locale} inputRef={inputRef} hasPhoto={walk.fieldPhotoUrls[point.id] !== undefined} />
      <ShareButton sharing={walk.sharing} label={labels.shareLabel} onShare={() => { onShare(point.id); }} />
    </div>
  );
}

function stopButtonOf(view: ItinerarySessionView, walk: WalkSurfaceState, handlers: WalkSurfaceHandlers, cluster: PointClusterView) {
  const active = selectedCluster(view, walk.selection)?.groupId === cluster.groupId;
  return <StopButton key={cluster.groupId} cluster={cluster} stamped={pointStamp(cluster.anchorPoint.id, walk.checkIns)} active={active} onSelect={() => { handlers.onSelectStop(cluster.anchorPoint.id); }} />;
}

function StopButton({ cluster, active, onSelect, stamped }: Readonly<{ cluster: PointClusterView; active: boolean; onSelect: () => void; stamped: "synced" | "queued" | "none" }>) {
  const tone = active ? "bg-inari-soft text-ink" : "text-ink-secondary hover:bg-surface-subtle";
  return (
    <button type="button" aria-pressed={active} onClick={onSelect} className={cn("walk-stop-tap v4-focus-ring inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 text-caption font-medium", tone)}>
      <span lang="ja" className="max-w-28 truncate">{cluster.anchorPoint.name}</span>
      {stamped === "none" ? null : <span aria-hidden="true" className={cn("inline-flex h-2 w-2 rounded-full", stamped === "queued" ? "bg-fox" : "bg-hanko")} />}
    </button>
  );
}

function StopSwitcher({ view, walk, handlers, locale }: Readonly<{ view: ItinerarySessionView; walk: WalkSurfaceState; handlers: WalkSurfaceHandlers; locale: WalkLocale }>) {
  return (
    <nav aria-label={walkCopy("stopSwitcherLabel", locale)} className="walk-stop-strip -mx-1 overflow-x-auto py-0.5">
      <div className="flex w-max min-w-full items-center gap-2 px-1">{view.clusters.map((cluster) => stopButtonOf(view, walk, handlers, cluster))}</div>
    </nav>
  );
}

function PhotoInput({ inputRef, handlers }: Readonly<{ inputRef: RefObject<HTMLInputElement | null>; handlers: WalkSurfaceHandlers }>) {
  const onChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    if (file !== undefined) handlers.onPhotoPicked(file);
    event.target.value = "";
  };
  return <input ref={inputRef} type="file" accept="image/*" capture="environment" onChange={onChange} className="sr-only min-h-11 min-w-11" aria-hidden="true" tabIndex={-1} />;
}

function nextClusterOf(view: ItinerarySessionView, current: PointClusterView): PointClusterView | undefined {
  const index = view.clusters.findIndex((cluster) => cluster.groupId === current.groupId);
  return index < 0 ? undefined : view.clusters[index + 1];
}

type SheetProps = FieldWalkSurfaceProps & Readonly<{ cluster: PointClusterView; labels: PointPostcardCompareLabels }>;

function FieldSheetTop({ cluster, walk, locale, labels, checkedIn }: SheetProps & Readonly<{ checkedIn: boolean }>) {
  const point = cluster.anchorPoint;
  return (
    <div className="flex flex-col">
      <StatusStrip walk={walk} cluster={cluster} locale={locale} offlineQueued={pointStamp(point.id, walk.checkIns) === "queued"} queueLabel={labels.offlineQueuedLabel} />
      <div className="mt-2.5 flex items-start justify-between gap-3"><StopTitle point={point} locale={locale} /><HankoBox checkedIn={checkedIn} label={labels.checkedInLabel} /></div>
    </div>
  );
}

function FieldSheetActions({ cluster, view, walk, locale, handlers, photoInputRef, labels, checkedIn }: SheetProps & Readonly<{ checkedIn: boolean }>) {
  const point = cluster.anchorPoint;
  const row = { point, checkedIn, labels, locale, walk, inputRef: photoInputRef, onCheckIn: handlers.onCheckIn, onShare: handlers.onShare, nextCluster: nextClusterOf(view, cluster), onSelectStop: handlers.onSelectStop };
  return <div data-walk-actions="" className="flex min-h-0 flex-1 flex-col gap-3"><ActionRow {...row} /><div className="mt-auto"><StopSwitcher view={view} walk={walk} handlers={handlers} locale={locale} /></div></div>;
}

function FieldSheet(props: SheetProps) {
  const stamp = pointStamp(props.cluster.anchorPoint.id, props.walk.checkIns);
  const checkedIn = stamp !== "none";
  return (
    <section className="relative flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 pb-[max(14px,env(safe-area-inset-bottom))] pt-3.5 max-[359px]:gap-2 max-[359px]:px-3.5 max-[359px]:pb-[max(8px,env(safe-area-inset-bottom))] max-[359px]:pt-2.5">
      <FieldSheetTop {...props} checkedIn={checkedIn} /><FieldSheetActions {...props} checkedIn={checkedIn} />
    </section>
  );
}

function emptyProgress(view: ItinerarySessionView, walk: WalkSurfaceState, locale: WalkLocale): string {
  const progress = walkProgress(view, walk.checkIns);
  return walkProgressText(progress.checkedIn, progress.total, locale);
}

function HeroEmpty({ view, walk, locale, handlers }: Readonly<{ view: ItinerarySessionView; walk: WalkSurfaceState; locale: WalkLocale; handlers: WalkSurfaceHandlers }>) {
  const labels = compareLabelsFor(locale);
  const loading = (walk.hydrating ?? false) && view.error === undefined;
  if (loading) return <section className="flex min-h-[260px] w-full items-center justify-center px-4"><StateNotice state="loading" label={labels.loadingLabel} rows={4} /><span className="sr-only">{emptyProgress(view, walk, locale)}</span></section>;
  if (view.error !== undefined) return <section className="flex min-h-[260px] w-full items-center justify-center px-4"><StateNotice state="error" title={labels.errorTitle} hint={labels.errorHint} retryLabel={labels.retryLabel} onRetry={handlers.onRetry} /><span className="sr-only">{emptyProgress(view, walk, locale)}</span></section>;
  return <section className="flex min-h-[260px] w-full items-center justify-center px-4"><StateNotice state="empty" title={labels.emptyTitle} hint={labels.emptyHint} /><span className="sr-only">{emptyProgress(view, walk, locale)}</span></section>;
}

function heroRegion(props: FieldWalkSurfaceProps): ReactNode {
  const cluster = selectedCluster(props.view, props.walk.selection);
  if (cluster === undefined) return <HeroEmpty view={props.view} walk={props.walk} locale={props.locale} handlers={props.handlers} />;
  const point = cluster.anchorPoint;
  const animeUrl = point.screenshot_url.trim();
  const fieldPhotoUrl = props.walk.fieldPhotoUrls[point.id];
  if (animeUrl === "" && (fieldPhotoUrl === undefined || fieldPhotoUrl === "")) return <HeroEmpty view={props.view} walk={props.walk} locale={props.locale} handlers={props.handlers} />;
  return <WalkHero point={point} animeUrl={animeUrl === "" ? undefined : animeUrl} fieldPhotoUrl={fieldPhotoUrl} labels={compareLabelsFor(props.locale)} locale={props.locale} backHref={props.backHref ?? "/routes"} progressText={walkProgressText(walkProgress(props.view, props.walk.checkIns).checkedIn, walkProgress(props.view, props.walk.checkIns).total, props.locale)} />;
}

function surfaceContent(props: FieldWalkSurfaceProps): ReactNode {
  const cluster = selectedCluster(props.view, props.walk.selection);
  const sheet = cluster === undefined ? null : <FieldSheet {...props} cluster={cluster} labels={compareLabelsFor(props.locale)} />;
  return <main className="flex min-h-0 flex-1 flex-col">{heroRegion(props)}{sheet}<PhotoInput inputRef={props.photoInputRef} handlers={props.handlers} /></main>;
}

export function FieldWalkSurface(props: FieldWalkSurfaceProps) {
  const frame = cn("mx-auto flex min-h-[100dvh] w-full max-w-3xl flex-col border-x border-hairline bg-washi text-ink md:max-w-[960px]", props.className);
  return <div data-walk-surface="" className={frame}><span className="sr-only">{props.walk.title}</span>{surfaceContent(props)}</div>;
}
