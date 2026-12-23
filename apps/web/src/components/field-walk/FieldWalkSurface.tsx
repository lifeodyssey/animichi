/**
 * `FieldWalkSurface` — the `/walk/$id` field posture rebuilt 1:1 on the Ryugi
 * `m-flow-4-walk-hanko` artboard: a full-bleed anime ↔ reality split stage
 * with a floating glass bar, then a Kyoto Washi field sheet carrying the
 * green offline-ready status, the 24px Kyoto Mincho stop title, the rotated
 * vermilion `巡礼済` hanko stamp, the shooting-angle guide, the emerald
 * `ここに来た` arrival CTA, the next-stop / photo / 9:16 share actions and
 * the horizontal stop switcher — all fitting above the fold.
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

function ConnectivityPill({ connectivity, locale }: Readonly<{ connectivity: WalkConnectivity; locale: WalkLocale }>) {
  const offline = connectivityOffline(connectivity);
  const text = offline ? offlinePillText(connectivity.pendingOutboxCount, locale) : walkCopy("onlineLabel", locale);
  const tone = offline ? "warning" : "positive";
  const shown = connectivity.syncing ? `${text} · ${walkCopy("syncingLabel", locale)}` : text;
  return <span aria-label={walkCopy("connectivityPillLabel", locale)} className="inline-flex"><Badge tone={tone}>{shown}</Badge></span>;
}

function ProximityBadge({ geo, cluster, locale }: Readonly<{ geo: WalkGeo; cluster: PointClusterView | undefined; locale: WalkLocale }>) {
  if (cluster === undefined) return null;
  const distance = clusterDistanceMeters(geo, cluster);
  if (distance === undefined) return null;
  const text = proximityText(distance, withinArrival(distance), locale);
  return <Badge tone={withinArrival(distance) ? "positive" : "neutral"}>{text}</Badge>;
}

function ReadyHint({ locale }: Readonly<{ locale: WalkLocale }>) {
  return <span className="inline-flex min-w-0 items-center gap-1.5 text-caption font-semibold text-positive"><span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-positive" /><span className="truncate">{walkCopy("offlineReadyHint", locale)}</span></span>;
}

function StatusStrip({ walk, cluster, locale, offlineQueued, queueLabel }: Readonly<{ walk: WalkSurfaceState; cluster: PointClusterView | undefined; locale: WalkLocale; offlineQueued: boolean; queueLabel: string }>) {
  return (
    <div data-walk-status="" className="flex min-w-0 flex-nowrap items-center gap-2 overflow-hidden whitespace-nowrap">
      <ConnectivityPill connectivity={walk.connectivity} locale={locale} /><ProximityBadge geo={walk.geo} cluster={cluster} locale={locale} />
      {offlineQueued ? <span className="sr-only">{queueLabel}</span> : <ReadyHint locale={locale} />}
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

function ShootingGuide({ text }: Readonly<{ text: string }>) {
  return <p className="m-0 mt-3 max-w-[34rem] border-t-[length:var(--hairline)] border-separator pt-3 text-base leading-[1.6] text-ink max-[359px]:mt-2 max-[359px]:pt-2 max-[359px]:text-sm">{text}</p>;
}

function ArrivePrimary({ point, handler, label, arriveLabel }: Readonly<{ point: Point; handler: (pointId: string) => void; label: string; arriveLabel: string }>) {
  return (
    <button type="button" aria-label={label} onClick={() => { handler(point.id); }} data-walk-arrive="ready" className="ui-tap v4-focus-ring inline-flex h-11 min-w-[168px] flex-[1.4] items-center justify-center gap-1.5 whitespace-nowrap rounded-[11px] border-0 bg-positive px-3 text-caption font-semibold text-on-positive transition-colors duration-[var(--dur-press)] ease-[var(--ease-out)] motion-reduce:transition-none max-[359px]:min-w-[132px]">
      <span aria-hidden="true">✓</span><span>{arriveLabel}</span>
    </button>
  );
}

function ArriveDone({ text }: Readonly<{ text: string }>) {
  return <span data-walk-arrive="done" className="inline-flex h-11 min-w-[168px] flex-[1.4] items-center justify-center gap-1.5 whitespace-nowrap rounded-[11px] bg-positive px-3 text-caption font-semibold text-on-positive max-[359px]:min-w-[132px]"><span aria-hidden="true">✓</span>{text}</span>;
}

function NextStopButton({ next, onSelect }: Readonly<{ next: PointClusterView; onSelect: (pointId: string) => void }>) {
  return (
    <button type="button" onClick={() => { onSelect(next.anchorPoint.id); }} className="ui-tap v4-focus-ring inline-flex h-11 min-w-[120px] flex-1 items-center justify-center gap-1.5 rounded-[11px] border border-hairline bg-surface-subtle px-3 text-caption font-semibold text-ink hover:bg-fill max-[359px]:min-w-[92px] max-[359px]:px-2">
      <span lang="ja" className="max-w-24 truncate">{next.anchorPoint.name}</span><span aria-hidden="true">→</span>
    </button>
  );
}

function PhotoButton({ locale, inputRef, hasPhoto }: Readonly<{ locale: WalkLocale; inputRef: RefObject<HTMLInputElement | null>; hasPhoto: boolean }>) {
  const label = hasPhoto ? walkCopy("replaceFieldPhotoLabel", locale) : walkCopy("addFieldPhotoLabel", locale);
  return <button type="button" onClick={() => { inputRef.current?.click(); }} className="ui-tap v4-focus-ring inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-[11px] border border-hairline bg-washi px-3 text-caption font-semibold text-ink hover:bg-surface-subtle">{label}</button>;
}

function ShareButton({ sharing, label, shareLabel, onShare }: Readonly<{ sharing: boolean; label: string; shareLabel: string; onShare: () => void }>) {
  return (
    <button type="button" aria-label={label} disabled={sharing} onClick={onShare} className="ui-tap v4-focus-ring inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-[11px] border border-hairline bg-washi px-3.5 text-caption font-semibold text-ink hover:bg-surface-subtle disabled:opacity-50">
      <span aria-hidden="true" className="tabular-nums">{shareLabel}</span>
    </button>
  );
}

function ArrivalRow({ point, checkedIn, labels, arriveLabel, arrivedLabel, onCheckIn, nextCluster, onSelectStop }: Readonly<{ point: Point; checkedIn: boolean; labels: PointPostcardCompareLabels; arriveLabel: string; arrivedLabel: string; onCheckIn: (pointId: string) => void; nextCluster: PointClusterView | undefined; onSelectStop: (pointId: string) => void }>) {
  const primary = checkedIn ? <ArriveDone text={arrivedLabel} /> : <ArrivePrimary point={point} handler={onCheckIn} label={labels.checkInLabel} arriveLabel={arriveLabel} />;
  return <div className="flex flex-wrap items-center gap-2.5 max-[359px]:gap-2">{primary}{nextCluster === undefined ? null : <NextStopButton next={nextCluster} onSelect={onSelectStop} />}</div>;
}

function UtilityRow({ locale, labels, sharing, inputRef, hasPhoto, onShare, pointId }: Readonly<{ locale: WalkLocale; labels: PointPostcardCompareLabels; sharing: boolean; inputRef: RefObject<HTMLInputElement | null>; hasPhoto: boolean; onShare: (pointId: string) => void; pointId: string }>) {
  return (
    <div className="flex items-center gap-2.5">
      <PhotoButton locale={locale} inputRef={inputRef} hasPhoto={hasPhoto} />
      <ShareButton sharing={sharing} label={labels.shareLabel} shareLabel={walkCopy("shareShortLabel", locale)} onShare={() => { onShare(pointId); }} />
    </div>
  );
}

function stopButtonOf(view: ItinerarySessionView, walk: WalkSurfaceState, handlers: WalkSurfaceHandlers, cluster: PointClusterView) {
  const active = selectedCluster(view, walk.selection)?.groupId === cluster.groupId;
  return <StopButton key={cluster.groupId} cluster={cluster} stamped={pointStamp(cluster.anchorPoint.id, walk.checkIns)} active={active} onSelect={() => { handlers.onSelectStop(cluster.anchorPoint.id); }} />;
}

function StopButton({ cluster, active, onSelect, stamped }: Readonly<{ cluster: PointClusterView; active: boolean; onSelect: () => void; stamped: "synced" | "queued" | "none" }>) {
  const tone = active ? "border-inari bg-inari-soft text-ink" : "border-hairline bg-surface text-ink-secondary";
  return (
    <button type="button" aria-pressed={active} onClick={onSelect} className={cn("walk-stop-tap v4-focus-ring inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 text-caption font-medium", tone)}>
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
      <ShootingGuide text={walkCopy("shootingGuide", locale)} />
    </div>
  );
}

function FieldSheetActions({ cluster, view, walk, locale, handlers, photoInputRef, labels, checkedIn }: SheetProps & Readonly<{ checkedIn: boolean }>) {
  const point = cluster.anchorPoint;
  const arrival = { point, checkedIn, labels, arriveLabel: walkCopy("arriveLabel", locale), arrivedLabel: walkCopy("arrivedLabel", locale), onCheckIn: handlers.onCheckIn, nextCluster: nextClusterOf(view, cluster), onSelectStop: handlers.onSelectStop };
  const utility = { locale, labels, sharing: walk.sharing, inputRef: photoInputRef, hasPhoto: walk.fieldPhotoUrls[point.id] !== undefined, onShare: handlers.onShare, pointId: point.id };
  return <div data-walk-actions="" className="flex flex-col gap-2.5 max-[359px]:gap-2"><ArrivalRow {...arrival} /><UtilityRow {...utility} /><StopSwitcher view={view} walk={walk} handlers={handlers} locale={locale} /></div>;
}

function FieldSheet(props: SheetProps) {
  const stamp = pointStamp(props.cluster.anchorPoint.id, props.walk.checkIns);
  const checkedIn = stamp !== "none";
  return (
    <section className="relative flex min-h-0 flex-1 flex-col justify-between gap-4 overflow-y-auto px-5 pb-[max(16px,env(safe-area-inset-bottom))] pt-4 max-[359px]:gap-2 max-[359px]:px-3.5 max-[359px]:pb-[max(10px,env(safe-area-inset-bottom))] max-[359px]:pt-2.5">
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
