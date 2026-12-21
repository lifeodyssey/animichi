/**
 * `ItineraryDraftList` — the curated itinerary draft as flat Kyoto-washi
 * rows: one stop per row, separated by hairline separators, never nested
 * card boxes. Pure props only: every verb leaves through `onCommand` as an
 * `ItineraryCommand` — swaps, the 6-second undo, the save, the error
 * dismissal — so the surface renders identically in Storybook and in the
 * workbench.
 */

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
  labels: ItineraryDraftListLabels;
  className?: string;
}>;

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

const SWAP_CHIP_CLASS = "ui-tap v4-focus-ring inline-flex items-center gap-1 rounded-full border border-hairline bg-washi px-3 text-caption text-ink active:bg-surface-subtle disabled:cursor-not-allowed disabled:opacity-50";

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
  return <span role="group" aria-label={labels.swapListLabel} className="flex flex-wrap gap-1">{chips}</span>;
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

function emitUndo(onCommand: (command: ItineraryCommand) => void): () => void {
  return () => {
    onCommand({ type: "undo" });
  };
}

function UndoStrip({ view, nowMs, labels, disabled, onCommand }: Readonly<{ view: ItinerarySessionView; nowMs: number; labels: ItineraryDraftListLabels; disabled: boolean; onCommand: (command: ItineraryCommand) => void }>) {
  if (!undoIsActive(view.undoAvailableUntil, nowMs)) return null;
  return (
    <div className="border-b border-separator px-3 py-2">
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
  return <div className="border-b border-separator px-3 py-2">{errorStripBody(labels, disabled, onCommand)}</div>;
}

function StopList({ stops, props }: Readonly<{ stops: readonly PointClusterView[]; props: ItineraryDraftListProps }>) {
  const rows = stops.map((cluster, index) => <StopRow key={cluster.groupId} cluster={cluster} index={index} props={props} />);
  return <ol className="divide-y divide-separator">{rows}</ol>;
}

function ListBody({ stops, props }: Readonly<{ stops: readonly PointClusterView[]; props: ItineraryDraftListProps }>) {
  const { labels } = props;
  if (draftListIsBusy(props.view.stage, stops.length)) return <StateNotice state="loading" label={labels.loadingTitle} rows={3} className="m-3" />;
  if (stops.length === 0) return <StateNotice state="empty" title={labels.emptyTitle} hint={labels.emptyHint} className="m-3" />;
  return <StopList stops={stops} props={props} />;
}

function emitSave(onCommand: (command: ItineraryCommand) => void, title: string): () => void {
  return () => {
    onCommand({ type: "save_route", title });
  };
}

function SaveFooter({ stops, props }: Readonly<{ stops: readonly PointClusterView[]; props: ItineraryDraftListProps }>) {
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
  const shellClass = cn("min-w-0 flex flex-col overflow-hidden rounded-2xl border border-hairline bg-surface", props.className);
  return <section aria-label={props.labels.draftListLabel} className={shellClass}>{draftSectionBody(props, stops, nowMs)}</section>;
}
