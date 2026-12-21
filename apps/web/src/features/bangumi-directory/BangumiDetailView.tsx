/**
 * `BangumiDetailView` — the `/anime/$bangumiId` Point directory. Pure props:
 * immutable rows, live selection state and callbacks; the route wrapper owns
 * every read and the navigation. Three contracts are load-bearing here:
 *
 * 1. Dynamic hue: the surface re-derives the accent token family from the
 *    Bangumi's deterministic hue (scoped `bangumi-hue-surface`, both
 *    appearances), never overriding text or background tokens.
 * 2. Virtualization: beyond `POINT_LIST_VIRTUALIZATION_THRESHOLD` rows the
 *    list renders only the visible window plus overscan rows, positioned over
 *    one full-height spacer; `aria-setsize` always reports the true total and
 *    `aria-posinset` the true 1-based position, so the a11y tree stays honest
 *    about rows the DOM does not carry.
 * 3. Multi-select handoff: selection lives outside the windowing, so a pick
 *    survives any scroll; it is capped by `MAX_ITINERARY_POINTS` and leaves
 *    through the `onStartItinerary` callback only.
 *
 * The shell is the page: the washi ground spans the whole viewport (no seam
 * below the content in either appearance), and the editorial column centers
 * inside it. The scroll viewport flexes between header and selection bar, so
 * the bar never floats mid-viewport and rows never clip mid-glyph.
 */

import { useMemo } from "react";
import { Button, StateNotice } from "../../components/ui/index";
import { cn } from "../../lib/utils";
import { MAX_ITINERARY_POINTS, POINT_LIST_VIRTUALIZATION_THRESHOLD } from "./lib/constants";
import { selectionIsFull, togglePointSelection } from "./lib/selection";
import type { DirectoryCopy, PointSelection } from "./lib/types";
import { HueAccent, hueStyle } from "./HueAccent";
import { FlatPointList, VirtualPointList, type ListSharedProps } from "./point-rows";
import "./directory.css";

export type BangumiDetailViewProps = Readonly<{
  bangumiId: string;
  hueDegrees: number;
  rows: readonly import("./lib/types").DirectoryPointRow[];
  selectedPointIds: readonly string[];
  onSelectionChange: (pointIds: readonly string[]) => void;
  onStartItinerary: (selection: PointSelection) => void;
  copy: DirectoryCopy;
  /** Restored scroll position of the directory list, in px; applied on mount. */
  initialScrollTopPx?: number;
  /** Reports the live scroll position so a wrapper can persist it across navigation. */
  onScrollChange?: (scrollTopPx: number) => void;
  dataState?: "ready" | "loading" | "error";
  onRetry?: () => void;
  className?: string;
}>;

function SelectionCount({ count, full, copy }: Readonly<{ count: number; full: boolean; copy: DirectoryCopy }>) {
  return (
    <>
      <span className="tabular-nums text-caption text-ink-secondary" aria-live="polite">{copy.selectedCountLabel(count, MAX_ITINERARY_POINTS)}</span>
      {full ? <span className="text-caption text-warning-ink">{copy.selectionFullHint}</span> : null}
    </>
  );
}

/* A disabled CTA keeps quiet paper and readable ink instead of washed-out
 * accent translucency — scoped to this button only; the shared primitive
 * stays untouched. */
const DISABLED_CTA = "disabled:opacity-100 disabled:border disabled:border-hairline disabled:bg-washi disabled:text-ink-secondary";

function SelectionBar({ count, full, copy, onClear, onStart }: Readonly<{ count: number; full: boolean; copy: DirectoryCopy; onClear: () => void; onStart: () => void }>) {
  return (
    <div className="flex flex-wrap items-center gap-3 border-t border-hairline pt-3">
      <SelectionCount count={count} full={full} copy={copy} />
      <span className="flex-1" />
      <Button variant="ghost" disabled={count === 0} onClick={onClear}>{copy.clearSelectionLabel}</Button>
      <Button variant="primary" className={DISABLED_CTA} disabled={count === 0} onClick={onStart}>{copy.startItineraryLabel}</Button>
    </div>
  );
}

function DetailStates({ state, copy, onRetry }: Readonly<{ state: "loading" | "error"; copy: DirectoryCopy; onRetry?: (() => void) | undefined }>) {
  if (state === "loading") return <StateNotice state="loading" label={copy.loadingLabel} rows={6} />;
  return <StateNotice state="error" title={copy.errorTitle} hint={copy.errorHint} retryLabel={copy.retryLabel} onRetry={onRetry} />;
}

interface DetailBodyProps extends ListSharedProps {
  readonly dataState: "ready" | "loading" | "error";
  readonly onRetry?: (() => void) | undefined;
  readonly initialScrollTopPx?: number | undefined;
  readonly onScrollChange?: ((scrollTopPx: number) => void) | undefined;
}

function DetailRows({ initialScrollTopPx, onScrollChange, ...shared }: ListSharedProps & Pick<DetailBodyProps, "initialScrollTopPx" | "onScrollChange">) {
  if (shared.rows.length > POINT_LIST_VIRTUALIZATION_THRESHOLD) {
    return <VirtualPointList {...shared} initialScrollTopPx={initialScrollTopPx ?? 0} onScrollChange={onScrollChange} />;
  }
  return <FlatPointList {...shared} />;
}

function DetailBody({ dataState, onRetry, ...listProps }: DetailBodyProps) {
  if (dataState === "loading" || dataState === "error") return <DetailStates state={dataState} copy={listProps.copy} onRetry={onRetry} />;
  if (listProps.rows.length === 0) return <StateNotice state="empty" title={listProps.copy.noPointsTitle} hint={listProps.copy.noPointsHint} />;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <DetailRows {...listProps} initialScrollTopPx={listProps.initialScrollTopPx} onScrollChange={listProps.onScrollChange} />
    </div>
  );
}

/** The directory heading block: the hue strip is decorative; the heading is text. */
function DetailHeader({ hueDegrees, copy, count }: Readonly<{ hueDegrees: number; copy: DirectoryCopy; count: number }>) {
  return (
    <div className="flex items-center gap-3">
      <HueAccent hueDegrees={hueDegrees} variant="strip" className="h-8" />
      <h2 className="text-prose font-semibold text-ink">{copy.directoryHeading}</h2>
      <span className="tabular-nums text-caption text-ink-secondary">{copy.pointsCountLabel(count)}</span>
    </div>
  );
}

function startSelection(props: BangumiDetailViewProps): PointSelection {
  return { bangumiId: props.bangumiId, pointIds: props.selectedPointIds };
}

function DetailFooter(props: BangumiDetailViewProps) {
  const bar = {
    count: props.selectedPointIds.length,
    full: selectionIsFull(props.selectedPointIds),
    copy: props.copy,
    onClear: () => { props.onSelectionChange([]); },
    onStart: () => { props.onStartItinerary(startSelection(props)); },
  };
  return <SelectionBar {...bar} />;
}

function useToggleSelection(selectedPointIds: readonly string[], onSelectionChange: (ids: readonly string[]) => void): (pointId: string) => void {
  return useMemo(
    () => (pointId: string) => { onSelectionChange(togglePointSelection(selectedPointIds, pointId)); },
    [selectedPointIds, onSelectionChange],
  );
}

function detailBodyProps(props: BangumiDetailViewProps, selected: ReadonlySet<string>, onToggle: (pointId: string) => void): DetailBodyProps {
  const scroll = { initialScrollTopPx: props.initialScrollTopPx, onScrollChange: props.onScrollChange };
  const list = { rows: props.rows, copy: props.copy, selected, full: selectionIsFull(props.selectedPointIds), onToggle };
  return { dataState: props.dataState ?? "ready", onRetry: props.onRetry, ...scroll, ...list };
}

function DetailColumn(props: BangumiDetailViewProps & Readonly<{ selected: ReadonlySet<string>; onToggle: (pointId: string) => void }>) {
  return (
    <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col gap-4 px-4 py-8 sm:px-6">
      <DetailHeader hueDegrees={props.hueDegrees} copy={props.copy} count={props.rows.length} />
      <DetailBody {...detailBodyProps(props, props.selected, props.onToggle)} />
      <DetailFooter {...props} />
    </div>
  );
}

function DetailSurface(props: BangumiDetailViewProps & Readonly<{ selected: ReadonlySet<string>; onToggle: (pointId: string) => void }>) {
  return (
    <div style={hueStyle(props.hueDegrees)} className={cn("bangumi-hue-surface flex min-h-[100dvh] w-full flex-col bg-washi text-ink", props.className)}>
      <DetailColumn {...props} />
    </div>
  );
}

export function BangumiDetailView(props: BangumiDetailViewProps) {
  const selected = useMemo(() => new Set(props.selectedPointIds), [props.selectedPointIds]);
  const onToggle = useToggleSelection(props.selectedPointIds, props.onSelectionChange);
  return <DetailSurface {...props} selected={selected} onToggle={onToggle} />;
}
