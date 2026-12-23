/**
 * `ItineraryDraftList` — the curated itinerary draft as flat Kyoto-washi
 * rows: one stop per row, separated by hairline separators, never nested
 * card boxes. Pure props only: every verb leaves through `onCommand` as an
 * `ItineraryCommand` — swaps, the 6-second undo, the save, the error
 * dismissal — so the surface renders identically in Storybook and in the
 * workbench.
 */

import { useState } from "react";
import type { DurationSplit, Point } from "@animichi/contract";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { StateNotice } from "../../components/ui/StateNotice";
import { UndoBanner } from "../../components/ui/UndoBanner";
import { cn } from "../../lib/utils";
import type { ItineraryCommand, ItinerarySessionView, PointClusterView } from "../itinerary-session/contract";
import { bangumiHueOf, bangumiLabelOf, clusterDistinctPoints } from "./lib/clusters";
import { CURATED_STOP_LIMIT, MAX_SWAP_CANDIDATES, UNDO_WINDOW_MS } from "./lib/constants";
import { durationHasTravel } from "./lib/duration";

export type ItineraryDraftListLabels = Readonly<{
  draftListLabel: string;
  loadingTitle: string;
  errorTitle: string;
  errorHint: string;
  dismissLabel: string;
  emptyTitle: string;
  emptyHint: string;
  transitLabel: string;
  walkLabel: string;
  minutesUnit: string;
  stopLabel: string;
  colocatedLabel: string;
  pointsUnit: string;
  swapAction: string;
  swapShortAction: string;
  pinnedLabel: string;
  swapListLabel: string;
  saveLabel: string;
  saveTitle: string;
  undoMessage: string;
  undoLabel: string;
}>;

export type ItineraryDraftListProps = Readonly<{
  view: ItinerarySessionView;
  onCommand: (command: ItineraryCommand) => void;
  selectedPointId?: string;
  onSelectPoint?: (pointId: string) => void;
  nowMs?: number;
  disabled?: boolean;
  /** Compact Option 1 Act 2 row posture: tabular clock time, 48×34 thumb,
   * single-line truncated title without per-stop work pills, inline swap
   * toggle & drawer. */
  compactRows?: boolean;
  /** Omit the built-in save footer when the parent workbench docks Save
   * alongside the dual-state composer. */
  hideFooter?: boolean;
  labels: ItineraryDraftListLabels;
  className?: string;
}>;

const DEFAULT_START_MINUTES = 14 * 60;
const DEFAULT_STOP_STRIDE = 24;

/** True while the 6-second undo window is still open at `nowMs`. */
export function undoIsActive(undoAvailableUntil: number | undefined, nowMs: number): boolean {
  return undoAvailableUntil !== undefined && undoAvailableUntil > nowMs;
}

/** The stop rows: at most CURATED_STOP_LIMIT clusters, in view order. */
export function curatedStopsOf(view: ItinerarySessionView): readonly PointClusterView[] {
  return view.clusters.slice(0, CURATED_STOP_LIMIT);
}

/** True while the fox is still upstream of a visible draft. */
export function draftListIsBusy(stage: ItinerarySessionView["stage"], stopCount: number): boolean {
  return stopCount === 0 && (stage === "recognizing" || stage === "planning" || stage === "curating");
}

/** The remaining undo fuse, clamped to the standing 6-second window, in milliseconds. */
export function undoWindowMsOf(undoAvailableUntil: number | undefined, nowMs: number): number {
  if (undoAvailableUntil === undefined) return 0;
  return Math.min(UNDO_WINDOW_MS, Math.max(0, undoAvailableUntil - nowMs));
}

function formatClock(totalMinutes: number): string {
  const hour = Math.floor(totalMinutes / 60) % 24;
  const minute = totalMinutes % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function arrivalMinutesAt(stops: readonly PointClusterView[], index: number): number {
  let minutes = DEFAULT_START_MINUTES;
  for (let i = 0; i < index; i += 1) {
    const step = stops[i]?.duration;
    const travel = step === undefined ? 0 : step.transitMinutes + step.walkMinutes + step.dwellMinutes;
    minutes += travel > 0 ? travel : DEFAULT_STOP_STRIDE;
  }
  return minutes;
}

function minutesText(minutes: number, unit: string): string {
  return `${String(minutes)} ${unit}`;
}

function durationParts(duration: DurationSplit, labels: ItineraryDraftListLabels): readonly string[] {
  const parts: string[] = [];
  if (duration.transitMinutes > 0) parts.push(`${labels.transitLabel} ${minutesText(duration.transitMinutes, labels.minutesUnit)}`);
  if (duration.walkMinutes > 0) parts.push(`${labels.walkLabel} ${minutesText(duration.walkMinutes, labels.minutesUnit)}`);
  return parts;
}

function DurationSplitText({ duration, labels }: Readonly<{ duration: DurationSplit; labels: ItineraryDraftListLabels }>) {
  if (!durationHasTravel(duration)) return null;
  return <span className="text-caption tabular-nums text-ink-secondary">{durationParts(duration, labels).join(" · ")}</span>;
}

const SWAP_CHIP_CLASS = "ui-tap v4-focus-ring inline-flex items-center gap-1 rounded-[8px] bg-surface-subtle px-2.5 text-caption font-medium text-ink hover:bg-fill disabled:cursor-not-allowed disabled:opacity-50";

function emitSwap(onCommand: (command: ItineraryCommand) => void, groupId: string, replacementPointId: string): () => void {
  return () => {
    onCommand({ type: "swap_anchor", groupId, replacementPointId });
  };
}

function SwapChip({ candidate, groupId, disabled, swapAction, onCommand }: Readonly<{ candidate: Point; groupId: string; disabled: boolean; swapAction: string; onCommand: (command: ItineraryCommand) => void }>) {
  return (
    <button type="button" disabled={disabled} onClick={emitSwap(onCommand, groupId, candidate.id)} aria-label={`${swapAction}: ${candidate.name}`} className={SWAP_CHIP_CLASS}>
      <span aria-hidden="true" className="text-ink-secondary">{swapAction}</span>
      <span lang="ja">{candidate.name}</span>
    </button>
  );
}

function swapCandidatesOf(cluster: PointClusterView): readonly Point[] {
  return cluster.swapCandidates.slice(0, MAX_SWAP_CANDIDATES);
}

function SwapRow({ cluster, labels, disabled, onCommand }: Readonly<{ cluster: PointClusterView; labels: ItineraryDraftListLabels; disabled: boolean; onCommand: (command: ItineraryCommand) => void }>) {
  const candidates = swapCandidatesOf(cluster);
  if (candidates.length === 0) return null;
  const chips = candidates.map((candidate) => <SwapChip key={candidate.id} candidate={candidate} groupId={cluster.groupId} disabled={disabled} swapAction={labels.swapAction} onCommand={onCommand} />);
  return <span role="group" aria-label={labels.swapListLabel} className="flex flex-wrap gap-1.5">{chips}</span>;
}

function AnchorText({ cluster, selected, coLocated }: Readonly<{ cluster: PointClusterView; selected: boolean; coLocated: string | undefined }>) {
  const color = selected ? "text-inari" : "text-ink";
  const coLocatedText = coLocated === undefined ? null : <span className="block whitespace-nowrap text-caption tabular-nums text-ink-secondary">{coLocated}</span>;
  return (
    <span className="min-w-0 flex-1">
      <span lang="ja" className={cn("block text-body font-medium", color)}>{cluster.anchorPoint.name}</span>
      {coLocatedText}
    </span>
  );
}

function coLocatedTextOf(cluster: PointClusterView, labels: ItineraryDraftListLabels): string | undefined {
  const distinctPoints = clusterDistinctPoints(cluster);
  if (distinctPoints.length <= 1) return undefined;
  return `${labels.colocatedLabel} · ${String(distinctPoints.length)} ${labels.pointsUnit}`;
}

function pressAnchor(onSelectPoint: ((pointId: string) => void) | undefined, pointId: string): () => void {
  return () => {
    if (onSelectPoint !== undefined) onSelectPoint(pointId);
  };
}

function StopHeadline({ cluster, labels, selected, onSelectPoint }: Readonly<{ cluster: PointClusterView; labels: ItineraryDraftListLabels; selected: boolean; onSelectPoint: ((pointId: string) => void) | undefined }>) {
  const anchor = cluster.anchorPoint;
  return (
    <button type="button" aria-pressed={selected} disabled={onSelectPoint === undefined} onClick={pressAnchor(onSelectPoint, anchor.id)} className="ui-tap v4-focus-ring flex min-w-0 flex-1 flex-wrap items-center gap-x-2 rounded-xl px-1 text-left active:bg-surface-subtle disabled:cursor-default">
      <AnchorText cluster={cluster} selected={selected} coLocated={coLocatedTextOf(cluster, labels)} />
      <Badge bangumiHue={bangumiHueOf(anchor.bangumi_id)}><span lang="ja">{bangumiLabelOf(anchor)}</span></Badge>
    </button>
  );
}

function stopMetaRowOf(cluster: PointClusterView, props: ItineraryDraftListProps) {
  const { labels, onCommand, disabled = false } = props;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-11">
      <DurationSplitText duration={cluster.duration} labels={labels} />
      <SwapRow cluster={cluster} labels={labels} disabled={disabled} onCommand={onCommand} />
    </span>
  );
}

function stopIndexLabelOf(index: number, stopLabel: string) {
  return <span className="w-8 shrink-0 text-caption tabular-nums text-ink-secondary">{index + 1}<span className="sr-only">{stopLabel}</span></span>;
}

function StopRow({ cluster, index, props }: Readonly<{ cluster: PointClusterView; index: number; props: ItineraryDraftListProps }>) {
  const { labels, selectedPointId, onSelectPoint } = props;
  return (
    <li className="flex flex-col gap-1 px-4 py-2">
      <span className="flex items-center gap-3">{stopIndexLabelOf(index, labels.stopLabel)}<StopHeadline cluster={cluster} labels={labels} selected={cluster.anchorPoint.id === selectedPointId} onSelectPoint={onSelectPoint} /></span>
      {stopMetaRowOf(cluster, props)}
    </li>
  );
}

function CompactThumb({ point }: Readonly<{ point: Point }>) {
  const src = point.screenshot_url.trim();
  return (
    <span className="photo-frame block h-[34px] w-12 shrink-0 rounded-[4px] bg-surface-subtle">
      {src !== "" ? <img src={src} alt="" className="block size-full object-cover" /> : <img src="/brand/torii.svg" alt="" width={18} height={18} className="mx-auto block size-[18px] opacity-55" />}
    </span>
  );
}

function compactSubtitleOf(cluster: PointClusterView, labels: ItineraryDraftListLabels): string {
  const parts: string[] = [];
  const colocated = coLocatedTextOf(cluster, labels);
  if (colocated !== undefined) parts.push(colocated);
  parts.push(...durationParts(cluster.duration, labels));
  return parts.join(" · ");
}

function CompactActionCell({ hasSwaps, swapOpen, disabled, labels, onToggleSwap }: Readonly<{ hasSwaps: boolean; swapOpen: boolean; disabled: boolean; labels: ItineraryDraftListLabels; onToggleSwap: () => void }>) {
  if (!hasSwaps) return <span className="inline-flex h-8 shrink-0 items-center rounded-[8px] bg-fox-soft px-2.5 text-caption font-semibold text-fox-ink">{labels.pinnedLabel}</span>;
  return (
    <button type="button" disabled={disabled} aria-expanded={swapOpen} onClick={onToggleSwap} className="ui-tap v4-focus-ring group inline-flex h-11 shrink-0 items-center justify-center rounded-[10px] border-0 bg-transparent px-0.5 disabled:opacity-50">
      <span className={cn("inline-flex h-8 items-center rounded-[8px] px-2.5 text-caption font-semibold", swapOpen ? "bg-fox-soft text-fox-ink" : "bg-surface-subtle text-ink group-hover:bg-fill")}>{labels.swapShortAction}</span>
    </button>
  );
}

function CompactStopMeta({ name, index, subtitle }: Readonly<{ name: string; index: number; subtitle: string }>) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate text-caption font-semibold text-ink"><span aria-hidden="true" className="text-ink-secondary">{`${String(index + 1)} · `}</span><span lang="ja">{name}</span></span>
      {subtitle === "" ? null : <span className="block truncate text-caption tabular-nums text-ink-secondary">{subtitle}</span>}
    </span>
  );
}

function CompactStopButton({ cluster, index, timeText, selected, labels, onSelectPoint }: Readonly<{ cluster: PointClusterView; index: number; timeText: string; selected: boolean; labels: ItineraryDraftListLabels; onSelectPoint?: (pointId: string) => void }>) {
  return (
    <button type="button" aria-pressed={selected} disabled={onSelectPoint === undefined} onClick={pressAnchor(onSelectPoint, cluster.anchorPoint.id)} className="ui-tap v4-focus-ring flex min-w-0 flex-1 items-center gap-2.5 rounded-[10px] border-0 bg-transparent px-0.5 text-left disabled:cursor-default">
      <span className={cn("w-11 shrink-0 text-caption font-bold tabular-nums", selected ? "text-inari" : "text-ink-secondary")}>{timeText}<span className="sr-only">{`${String(index + 1)}${labels.stopLabel}`}</span></span>
      <CompactThumb point={cluster.anchorPoint} /><CompactStopMeta name={cluster.anchorPoint.name} index={index} subtitle={compactSubtitleOf(cluster, labels)} />
    </button>
  );
}

function compactRowTone(selected: boolean): string {
  return selected ? "bg-inari-soft -mx-2.5 px-2.5 rounded-[10px] border-b-transparent" : "border-b-[length:var(--hairline)] border-separator";
}

function CompactSwapDrawer({ visible, cluster, props }: Readonly<{ visible: boolean; cluster: PointClusterView; props: ItineraryDraftListProps }>) {
  if (!visible) return null;
  return <div className="pb-1.5 pl-[52px] pt-1"><SwapRow cluster={cluster} labels={props.labels} disabled={props.disabled === true} onCommand={props.onCommand} /></div>;
}

function CompactStopRow({ cluster, index, stops, swapOpen, onToggleSwap, props }: Readonly<{ cluster: PointClusterView; index: number; stops: readonly PointClusterView[]; swapOpen: boolean; onToggleSwap: () => void; props: ItineraryDraftListProps }>) {
  const selected = cluster.anchorPoint.id === (props.selectedPointId ?? stops[0]?.anchorPoint.id);
  const hasSwaps = swapCandidatesOf(cluster).length > 0;
  return (
    <li className={cn("flex flex-col py-1.5", compactRowTone(selected))}>
      <div className="flex items-center gap-2"><CompactStopButton cluster={cluster} index={index} timeText={formatClock(arrivalMinutesAt(stops, index))} selected={selected} labels={props.labels} onSelectPoint={props.onSelectPoint} /><CompactActionCell hasSwaps={hasSwaps} swapOpen={swapOpen} disabled={props.disabled === true} labels={props.labels} onToggleSwap={onToggleSwap} /></div>
      <CompactSwapDrawer visible={swapOpen && hasSwaps} cluster={cluster} props={props} />
    </li>
  );
}

function emitUndo(onCommand: (command: ItineraryCommand) => void): () => void {
  return () => {
    onCommand({ type: "undo" });
  };
}

function UndoStrip({ view, nowMs, labels, disabled, onCommand }: Readonly<{ view: ItinerarySessionView; nowMs: number; labels: ItineraryDraftListLabels; disabled: boolean; onCommand: (command: ItineraryCommand) => void }>) {
  if (!undoIsActive(view.undoAvailableUntil, nowMs)) return null;
  return (
    <div className="border-b-[length:var(--hairline)] border-separator py-2">
      <UndoBanner key={String(view.undoAvailableUntil)} message={labels.undoMessage} undoLabel={labels.undoLabel} windowMs={undoWindowMsOf(view.undoAvailableUntil, nowMs)} disabled={disabled} onUndo={emitUndo(onCommand)} onExpire={() => undefined} />
    </div>
  );
}

function DismissButton({ labels, disabled, onCommand }: Readonly<{ labels: ItineraryDraftListLabels; disabled: boolean; onCommand: (command: ItineraryCommand) => void }>) {
  const dismiss = () => {
    onCommand({ type: "dismiss_error" });
  };
  return <button type="button" disabled={disabled} onClick={dismiss} className="ui-tap v4-focus-ring shrink-0 rounded-full border border-hairline bg-washi px-4 text-caption font-semibold text-ink active:bg-surface-subtle disabled:cursor-not-allowed disabled:opacity-50">{labels.dismissLabel}</button>;
}

function errorStripBody(labels: ItineraryDraftListLabels, disabled: boolean, onCommand: (command: ItineraryCommand) => void) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-hairline bg-surface px-3 py-2">
      <span className="min-w-0 flex-1 text-caption text-negative">{`${labels.errorTitle} — ${labels.errorHint}`}</span>
      <DismissButton labels={labels} disabled={disabled} onCommand={onCommand} />
    </div>
  );
}

function ErrorStrip({ view, labels, disabled, onCommand }: Readonly<{ view: ItinerarySessionView; labels: ItineraryDraftListLabels; disabled: boolean; onCommand: (command: ItineraryCommand) => void }>) {
  if (view.error === undefined) return null;
  return <div className="border-b-[length:var(--hairline)] border-separator py-2">{errorStripBody(labels, disabled, onCommand)}</div>;
}

function CompactStopList({ stops, props }: Readonly<{ stops: readonly PointClusterView[]; props: ItineraryDraftListProps }>) {
  const [openSwapGroup, setOpenSwapGroup] = useState<string | null>(null);
  const toggle = (groupId: string) => { setOpenSwapGroup((prev) => (prev === groupId ? null : groupId)); };
  return (
    <ol className="flex flex-col">
      {stops.map((cluster, index) => <CompactStopRow key={cluster.groupId} cluster={cluster} index={index} stops={stops} swapOpen={openSwapGroup === cluster.groupId} onToggleSwap={() => { toggle(cluster.groupId); }} props={props} />)}
    </ol>
  );
}

function StopList({ stops, props }: Readonly<{ stops: readonly PointClusterView[]; props: ItineraryDraftListProps }>) {
  if (props.compactRows === true) return <CompactStopList stops={stops} props={props} />;
  const rows = stops.map((cluster, index) => <StopRow key={cluster.groupId} cluster={cluster} index={index} props={props} />);
  return <ol className="divide-y divide-separator">{rows}</ol>;
}

function ListBody({ stops, props }: Readonly<{ stops: readonly PointClusterView[]; props: ItineraryDraftListProps }>) {
  const { labels } = props;
  if (draftListIsBusy(props.view.stage, stops.length)) return <StateNotice state="loading" label={labels.loadingTitle} rows={3} className="my-2" />;
  if (stops.length === 0) return <StateNotice state="empty" title={labels.emptyTitle} hint={labels.emptyHint} className="my-2" />;
  return <StopList stops={stops} props={props} />;
}

function emitSave(onCommand: (command: ItineraryCommand) => void, title: string): () => void {
  return () => {
    onCommand({ type: "save_route", title });
  };
}

function SaveFooter({ stops, props }: Readonly<{ stops: readonly PointClusterView[]; props: ItineraryDraftListProps }>) {
  if (props.hideFooter === true) return null;
  const { labels, disabled = false, onCommand } = props;
  return (
    <div className="border-t border-separator px-3 py-2">
      <Button variant="primary" disabled={disabled || stops.length === 0} onClick={emitSave(onCommand, labels.saveTitle)} className="w-full">{labels.saveLabel}</Button>
    </div>
  );
}

function draftSectionBody(props: ItineraryDraftListProps, stops: readonly PointClusterView[], nowMs: number) {
  const { view, labels, disabled = false, onCommand } = props;
  return (
    <>
      <UndoStrip view={view} nowMs={nowMs} labels={labels} disabled={disabled} onCommand={onCommand} />
      <ErrorStrip view={view} labels={labels} disabled={disabled} onCommand={onCommand} />
      <ListBody stops={stops} props={props} /><SaveFooter stops={stops} props={props} />
    </>
  );
}

export function ItineraryDraftList(props: ItineraryDraftListProps) {
  const stops = curatedStopsOf(props.view);
  const nowMs = props.nowMs ?? Date.now();
  const base = props.compactRows === true ? "min-w-0 flex flex-col" : "min-w-0 flex flex-col overflow-hidden rounded-2xl border border-hairline bg-surface";
  return <section aria-label={props.labels.draftListLabel} className={cn(base, props.className)}>{draftSectionBody(props, stops, nowMs)}</section>;
}
