/**
 * `FieldWalkSurface` — the `/walk/$id` field posture: a calm Kyoto washi
 * companion the walker holds in one hand. The compact walk bar carries the
 * route title, the tabular 巡礼済 progress, the honest connectivity pill and
 * the geo proximity badge; the hero is the field-posture compare postcard
 * with its 44px slider, the 巡礼済 hanko and the offline-queued badge; the
 * stop switcher steps through every curated stop on 44px targets inside a
 * strip that scrolls horizontally without ever overflowing the page.
 *
 * Pure-props composition layer: connectivity, outbox replay, geo fixes,
 * object URLs and EXIF stripping are all host duties — nothing here touches
 * the network, storage, navigator, or a timer.
 */

import type { ChangeEvent, ReactNode, RefObject } from "react";
import type { Point } from "@animichi/contract";
import { Badge } from "../ui/Badge";
import { StateNotice } from "../ui/StateNotice";
import type { ItinerarySessionView, PointClusterView } from "../../features/itinerary-session/contract";
import type { PointPostcardCompareLabels } from "../../features/pilgrimage-stage/PointPostcardCompare";
import { PointPostcardCompare } from "../../features/pilgrimage-stage/PointPostcardCompare";
import { compareLabels } from "../../features/pilgrimage-stage/stories-copy";
import { cn } from "../../lib/utils";
import "./walk-frame.css";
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

function WalkBarTitleRow({ walk, progress, locale }: Readonly<{ walk: WalkSurfaceState; progress: { checkedIn: number; total: number }; locale: WalkLocale }>) {
  return (
    <div className="flex items-center gap-2">
      <span className="min-w-0 flex-1 truncate text-body font-semibold text-ink">{walk.title}</span>
      <span className="tabular-nums shrink-0 text-caption text-ink-secondary">{walkProgressText(progress.checkedIn, progress.total, locale)}</span>
    </div>
  );
}

function WalkBarPillRow({ walk, cluster, locale }: Readonly<{ walk: WalkSurfaceState; cluster: PointClusterView | undefined; locale: WalkLocale }>) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ConnectivityPill connectivity={walk.connectivity} locale={locale} />
      <ProximityBadge geo={walk.geo} cluster={cluster} locale={locale} />
    </div>
  );
}

/* The compact walk bar: title row, then the pill row — never squeezed into
 * one line at 320px because the pills wrap under the title. */
function WalkBar({ view, walk, locale }: Readonly<{ view: ItinerarySessionView; walk: WalkSurfaceState; locale: WalkLocale }>) {
  const cluster = selectedCluster(view, walk.selection);
  return (
    <header aria-label={walkCopy("walkBarLabel", locale)} className="flex flex-col gap-1.5 border-b border-hairline bg-washi px-4 py-2">
      <WalkBarTitleRow walk={walk} progress={walkProgress(view, walk.checkIns)} locale={locale} />
      <WalkBarPillRow walk={walk} cluster={cluster} locale={locale} />
    </header>
  );
}

function stopStopClass(active: boolean): string {
  return cn("walk-stop-tap v4-focus-ring inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 text-caption font-medium", active ? "border-inari bg-inari-soft text-ink" : "border-hairline bg-surface text-ink-secondary");
}

function StopHanko({ stamped }: Readonly<{ stamped: "synced" | "queued" | "none" }>) {
  if (stamped === "none") return null;
  return <span aria-hidden="true" className={cn("inline-flex h-2 w-2 rounded-full", stamped === "queued" ? "bg-fox" : "bg-hanko")} />;
}

function StopButton({ cluster, active, onSelect, stamped }: Readonly<{ cluster: PointClusterView; active: boolean; onSelect: () => void; stamped: "synced" | "queued" | "none" }>) {
  return (
    <button type="button" aria-pressed={active} onClick={onSelect} className={stopStopClass(active)}>
      <span lang="ja" className="max-w-28 truncate">{cluster.anchorPoint.name}</span>
      <StopHanko stamped={stamped} />
    </button>
  );
}

/* B6 (Pixel QA r1): an empty walk renders NO switcher at all — the strip of
 * zero stops was a dead bottom bar framing a surface that already explains
 * itself through the hero's empty notice. */
function stopButtonOf(view: ItinerarySessionView, walk: WalkSurfaceState, handlers: WalkSurfaceHandlers, cluster: PointClusterView) {
  const active = selectedCluster(view, walk.selection)?.groupId === cluster.groupId;
  return (
    <StopButton key={cluster.groupId} cluster={cluster} stamped={pointStamp(cluster.anchorPoint.id, walk.checkIns)}
      active={active} onSelect={() => { handlers.onSelectStop(cluster.anchorPoint.id); }} />
  );
}

function StopSwitcher({ view, walk, handlers, locale }: Readonly<{ view: ItinerarySessionView; walk: WalkSurfaceState; handlers: WalkSurfaceHandlers; locale: WalkLocale }>) {
  return (
    <nav aria-label={walkCopy("stopSwitcherLabel", locale)} className="walk-stop-strip sticky bottom-0 overflow-x-auto border-t border-hairline bg-surface">
      <div className="flex w-max min-w-full items-center gap-2 px-3 py-2">
        {view.clusters.map((cluster) => stopButtonOf(view, walk, handlers, cluster))}
      </div>
    </nav>
  );
}

function PhotoPickButton({ locale, inputRef, hasPhoto }: Readonly<{ locale: WalkLocale; inputRef: RefObject<HTMLInputElement | null>; hasPhoto: boolean }>) {
  const label = hasPhoto ? walkCopy("replaceFieldPhotoLabel", locale) : walkCopy("addFieldPhotoLabel", locale);
  const openPicker = (): void => inputRef.current?.click();
  return <button type="button" onClick={openPicker} className="ui-tap v4-focus-ring inline-flex items-center gap-1.5 rounded-full border border-hairline bg-washi px-3 text-caption font-medium text-ink active:bg-surface-subtle">{label}</button>;
}

function PhotoInput({ inputRef, handlers }: Readonly<{ inputRef: RefObject<HTMLInputElement | null>; handlers: WalkSurfaceHandlers }>) {
  const onChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    if (file !== undefined) handlers.onPhotoPicked(file);
    event.target.value = "";
  };
  return <input ref={inputRef} type="file" accept="image/*" capture="environment" onChange={onChange} className="sr-only min-h-11 min-w-11" aria-hidden="true" tabIndex={-1} />;
}

function heroBodyState(view: ItinerarySessionView, hydrating: boolean): { loading: boolean; error: string | undefined } {
  const loading = hydrating && view.error === undefined;
  return { loading, error: view.error };
}

function HeroPostcard({ view, walk, locale, handlers }: Readonly<{ view: ItinerarySessionView; walk: WalkSurfaceState; locale: WalkLocale; handlers: WalkSurfaceHandlers }>) {
  const cluster = selectedCluster(view, walk.selection);
  if (cluster === undefined) return <HeroEmpty view={view} walk={walk} locale={locale} handlers={handlers} />;
  return <ComparePostcard cluster={cluster} view={view} walk={walk} locale={locale} handlers={handlers} />;
}

function HeroEmpty({ view, walk, locale, handlers }: Readonly<{ view: ItinerarySessionView; walk: WalkSurfaceState; locale: WalkLocale; handlers: WalkSurfaceHandlers }>) {
  const labels = compareLabelsFor(locale);
  const state = heroBodyState(view, walk.hydrating ?? false);
  if (state.loading) return <StateNotice state="loading" label={labels.loadingLabel} rows={4} className="m-3" />;
  if (state.error !== undefined) return <StateNotice state="error" title={labels.errorTitle} hint={labels.errorHint} retryLabel={labels.retryLabel} onRetry={handlers.onRetry} className="m-3" />;
  return <StateNotice state="empty" title={labels.emptyTitle} hint={labels.emptyHint} className="m-3" />;
}

function stampFlagsOf(pointId: string, walk: WalkSurfaceState): { checkedIn: boolean; offlineQueued: boolean } {
  const stamp = pointStamp(pointId, walk.checkIns);
  return { checkedIn: stamp !== "none", offlineQueued: stamp === "queued" };
}

function photoUrlOf(point: Point, walk: WalkSurfaceState): string | undefined {
  return walk.fieldPhotoUrls[point.id];
}

/* `walk-field-compare shrink-0` is load-bearing layout, not decoration: the
 * field surface must never compress the postcard inside the scrolling main,
 * or overflow-hidden would clip the hanko action row. */
function postcardCompareNode(point: Point, walk: WalkSurfaceState, view: ItinerarySessionView, locale: WalkLocale, handlers: WalkSurfaceHandlers, stamps: Readonly<{ checkedIn: boolean; offlineQueued: boolean }>): ReactNode {
  return (
    <PointPostcardCompare point={point} fieldPhotoUrl={photoUrlOf(point, walk)} labels={compareLabelsFor(locale)}
      className="walk-field-compare shrink-0"
      checkedIn={stamps.checkedIn} offlineQueued={stamps.offlineQueued} sharing={walk.sharing}
      loading={heroBodyState(view, walk.hydrating ?? false).loading} error={view.error}
      onCheckIn={handlers.onCheckIn} onShare={handlers.onShare} onRetry={handlers.onRetry} />
  );
}

function ComparePostcard({ cluster, view, walk, locale, handlers }: Readonly<{ cluster: PointClusterView; view: ItinerarySessionView; walk: WalkSurfaceState; locale: WalkLocale; handlers: WalkSurfaceHandlers }>) {
  const point = cluster.anchorPoint;
  return postcardCompareNode(point, walk, view, locale, handlers, stampFlagsOf(point.id, walk));
}

/* The capture button belongs to ONE selected stop: an empty walk has no
 * stop to file the photo under, and a photo taken on stop 1 must never
 * relabel stop 2's button — `hasPhoto` is the selected point's own URL. */
function mainRowOf(view: ItinerarySessionView, locale: WalkLocale, walk: WalkSurfaceState, inputRef: RefObject<HTMLInputElement | null>): ReactNode {
  const cluster = selectedCluster(view, walk.selection);
  if (cluster === undefined) return null;
  const hasPhoto = walk.fieldPhotoUrls[cluster.anchorPoint.id] !== undefined;
  return <div className="flex items-center justify-end px-1 pt-1"><PhotoPickButton locale={locale} inputRef={inputRef} hasPhoto={hasPhoto} /></div>;
}

function SurfaceMain(props: FieldWalkSurfaceProps) {
  const { view, walk, locale, handlers, photoInputRef } = props;
  return (
    <main className="flex min-h-0 flex-1 flex-col gap-1 px-3 py-2">
      <HeroPostcard view={view} walk={walk} locale={locale} handlers={handlers} />
      {mainRowOf(view, locale, walk, photoInputRef)}
    </main>
  );
}

function stopSwitcherOf(props: FieldWalkSurfaceProps): ReactNode {
  if (props.view.clusters.length === 0) return null;
  return <StopSwitcher view={props.view} walk={props.walk} handlers={props.handlers} locale={props.locale} />;
}

function surfaceContent(props: FieldWalkSurfaceProps): ReactNode {
  return (
    <>
      <WalkBar view={props.view} walk={props.walk} locale={props.locale} />
      <SurfaceMain {...props} />
      {stopSwitcherOf(props)}
      <PhotoInput inputRef={props.photoInputRef} handlers={props.handlers} />
    </>
  );
}

export function FieldWalkSurface(props: FieldWalkSurfaceProps) {
  /* The walk posture is a one-hand field companion, so on a desktop fold it
   * keeps the same reading measure every other v4 editorial surface uses
   * rather than stretching a phone layout across the whole window — the
   * compare slider, the pills and the stop strip stay in one centred column
   * (B6, Pixel QA r1). */
  const frame = cn("mx-auto flex min-h-[100dvh] w-full max-w-3xl flex-col border-x border-hairline bg-washi text-ink", props.className);
  return <div className={frame}>{surfaceContent(props)}</div>;
}
