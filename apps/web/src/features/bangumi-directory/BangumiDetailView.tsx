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
 *    survives any scroll; it is capped by `MAX_HANDOFF_POINTS` and leaves
 *    through the `onStartItinerary` callback only.
 */

import { useEffect, useMemo } from "react";
import type { CSSProperties, UIEvent } from "react";
import { Button, StateNotice } from "../../components/ui/index";
import { cn } from "../../lib/utils";
import { MAX_HANDOFF_POINTS, POINT_LIST_VIRTUALIZATION_THRESHOLD, VIRTUAL_ROW_HEIGHT_PX } from "./lib/constants";
import { selectionIsFull, togglePointSelection } from "./lib/selection";
import type { DirectoryCopy, DirectoryPointRow, PointSelection } from "./lib/types";
import { HueAccent, hueStyle } from "./HueAccent";
import { useVirtualRows } from "./use-virtual-rows";
import "./directory.css";

export type BangumiDetailViewProps = Readonly<{
  bangumiId: string;
  hueDegrees: number;
  rows: readonly DirectoryPointRow[];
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

/** The directory list never grows past this share of the viewport height. */
const VIEWPORT_MAX_HEIGHT_VH = 60;

const ROW_BUTTON_BASE =
  "v4-focus-ring flex h-full w-full items-center rounded-xl px-3 text-left"
  + " transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none"
  + " disabled:cursor-not-allowed disabled:opacity-50";

function rowButtonClass(selected: boolean): string {
  return cn(ROW_BUTTON_BASE, selected ? "bg-inari-soft" : "hover:bg-surface-subtle active:bg-surface-subtle");
}

function selectionDotClass(selected: boolean): string {
  return cn("h-2.5 w-2.5 shrink-0 rounded-full border", selected ? "border-inari bg-inari" : "border-separator bg-transparent");
}

function absoluteRowStyle(topPx: number): CSSProperties {
  return { transform: `translateY(${String(topPx)}px)`, height: `${String(VIRTUAL_ROW_HEIGHT_PX)}px` };
}

function PointRowMeta({ row, copy }: Readonly<{ row: DirectoryPointRow; copy: DirectoryCopy }>) {
  const facts: string[] = [];
  if (row.episode !== undefined) facts.push(copy.episodeLabel(row.episode));
  if (row.city !== undefined) facts.push(row.city);
  if (facts.length === 0) return null;
  return <span className="truncate text-caption text-ink-secondary">{facts.join(" · ")}</span>;
}

function PointRowText({ row, copy }: Readonly<{ row: DirectoryPointRow; copy: DirectoryCopy }>) {
  return (
    <span className="flex min-w-0 flex-col">
      <span lang="ja" className="truncate text-body font-medium text-ink">{row.name}</span>
      <PointRowMeta row={row} copy={copy} />
    </span>
  );
}

function PointRowContent({ row, copy, selected }: Readonly<{ row: DirectoryPointRow; copy: DirectoryCopy; selected: boolean }>) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-3">
      <span aria-hidden="true" className={selectionDotClass(selected)} />
      <PointRowText row={row} copy={copy} />
    </span>
  );
}

function PointRowButton(props: Readonly<{ row: DirectoryPointRow; copy: DirectoryCopy; selected: boolean; disabled: boolean; onToggle: () => void }>) {
  return (
    <button type="button" aria-pressed={props.selected} disabled={props.disabled} onClick={props.onToggle} className={rowButtonClass(props.selected)}>
      <PointRowContent row={props.row} copy={props.copy} selected={props.selected} />
    </button>
  );
}

interface RowShellProps {
  readonly row: DirectoryPointRow;
  readonly copy: DirectoryCopy;
  readonly totalRows: number;
  readonly position: number;
  readonly selected: ReadonlySet<string>;
  readonly full: boolean;
  readonly virtual: boolean;
  readonly onToggle: (pointId: string) => void;
}

function shellFrame(virtual: boolean, position: number): { className?: string; style: CSSProperties } {
  if (!virtual) return { style: { height: `${String(VIRTUAL_ROW_HEIGHT_PX)}px` } };
  return { className: "absolute inset-x-0 top-0", style: absoluteRowStyle((position - 1) * VIRTUAL_ROW_HEIGHT_PX) };
}

/** One directory row with identical semantics in both list modes: the shell
 * carries the listitem role and position facts, the button the interaction. */
function RowShell({ row, copy, totalRows, position, selected, full, virtual, onToggle }: RowShellProps) {
  const frame = shellFrame(virtual, position);
  return (
    <div role="listitem" aria-setsize={totalRows} aria-posinset={position} className={frame.className} style={frame.style}>
      <PointRowButton row={row} copy={copy} selected={selected.has(row.pointId)} disabled={!selected.has(row.pointId) && full} onToggle={() => { onToggle(row.pointId); }} />
    </div>
  );
}

interface ListSharedProps {
  readonly rows: readonly DirectoryPointRow[];
  readonly copy: DirectoryCopy;
  readonly selected: ReadonlySet<string>;
  readonly full: boolean;
  readonly onToggle: (pointId: string) => void;
}

function FlatPointList({ rows, copy, selected, full, onToggle }: ListSharedProps) {
  return (
    <div role="list" aria-label={copy.directoryHeading} className="flex w-full flex-col" data-testid="point-directory-scroll">
      {rows.map((row, index) => (
        <RowShell key={row.pointId} row={row} copy={copy} totalRows={rows.length} position={index + 1} selected={selected} full={full} virtual={false} onToggle={onToggle} />
      ))}
    </div>
  );
}

interface VirtualListProps extends ListSharedProps {
  readonly initialScrollTopPx: number;
  readonly onScrollChange?: ((scrollTopPx: number) => void) | undefined;
}

function useRestoredScroll(binding: ReturnType<typeof useVirtualRows>, initialScrollTopPx: number): void {
  useEffect(() => {
    const element = binding.containerRef.current;
    if (element !== null && initialScrollTopPx > 0) element.scrollTop = initialScrollTopPx;
  }, [binding.containerRef, initialScrollTopPx]);
}

function WindowRows({ rows, copy, selected, full, onToggle, window }: ListSharedProps & Readonly<{ window: { startIndex: number; endIndex: number } }>) {
  return (
    <>
      {rows.slice(window.startIndex, window.endIndex).map((row, index) => (
        <RowShell key={row.pointId} row={row} copy={copy} totalRows={rows.length} position={window.startIndex + index + 1} selected={selected} full={full} virtual onToggle={onToggle} />
      ))}
    </>
  );
}

function scrollViewportStyle(): CSSProperties {
  return { maxHeight: `${String(VIEWPORT_MAX_HEIGHT_VH)}vh` };
}

interface ScrollWindowProps extends VirtualListProps {
  readonly binding: ReturnType<typeof useVirtualRows>;
  readonly handleScroll: (event: UIEvent<HTMLDivElement>) => void;
}

function ScrollWindow({ rows, copy, selected, full, onToggle, binding, handleScroll }: ScrollWindowProps) {
  const spacerStyle: CSSProperties = { height: `${String(binding.window.totalHeightPx)}px` };
  return (
    <div ref={binding.containerRef} onScroll={handleScroll} className="relative w-full overflow-y-auto overscroll-contain" style={scrollViewportStyle()} data-testid="point-directory-scroll">
      <div role="list" aria-label={copy.directoryHeading} className="relative w-full" style={spacerStyle}>
        <WindowRows rows={rows} copy={copy} selected={selected} full={full} onToggle={onToggle} window={binding.window} />
      </div>
    </div>
  );
}

function useWindowedScroll(binding: ReturnType<typeof useVirtualRows>, onScrollChange: ((px: number) => void) | undefined) {
  return (event: UIEvent<HTMLDivElement>) => {
    binding.onScroll(event);
    onScrollChange?.(event.currentTarget.scrollTop);
  };
}

function VirtualPointList(props: VirtualListProps) {
  const binding = useVirtualRows(props.rows.length);
  useRestoredScroll(binding, props.initialScrollTopPx);
  const handleScroll = useWindowedScroll(binding, props.onScrollChange);
  return <ScrollWindow {...props} binding={binding} handleScroll={handleScroll} />;
}

function SelectionCount({ count, full, copy }: Readonly<{ count: number; full: boolean; copy: DirectoryCopy }>) {
  return (
    <>
      <span className="tabular-nums text-caption text-ink-secondary" aria-live="polite">{copy.selectedCountLabel(count, MAX_HANDOFF_POINTS)}</span>
      {full ? <span className="text-caption text-warning-ink">{copy.selectionFullHint}</span> : null}
    </>
  );
}

function SelectionBar({ count, full, copy, onClear, onStart }: Readonly<{ count: number; full: boolean; copy: DirectoryCopy; onClear: () => void; onStart: () => void }>) {
  return (
    <div className="flex flex-wrap items-center gap-3 border-t border-hairline pt-3">
      <SelectionCount count={count} full={full} copy={copy} />
      <span className="flex-1" />
      <Button variant="ghost" disabled={count === 0} onClick={onClear}>{copy.clearSelectionLabel}</Button>
      <Button variant="primary" disabled={count === 0} onClick={onStart}>{copy.startItineraryLabel}</Button>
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

function DetailRows({ rows, copy, selected, full, onToggle, initialScrollTopPx, onScrollChange }: ListSharedProps & Pick<DetailBodyProps, "initialScrollTopPx" | "onScrollChange">) {
  const shared = { rows, copy, selected, full, onToggle };
  if (rows.length > POINT_LIST_VIRTUALIZATION_THRESHOLD) {
    return <VirtualPointList {...shared} initialScrollTopPx={initialScrollTopPx ?? 0} onScrollChange={onScrollChange} />;
  }
  return <FlatPointList {...shared} />;
}

function DetailBody({ dataState, onRetry, ...listProps }: DetailBodyProps) {
  if (dataState === "loading" || dataState === "error") return <DetailStates state={dataState} copy={listProps.copy} onRetry={onRetry} />;
  if (listProps.rows.length === 0) return <StateNotice state="empty" title={listProps.copy.noPointsTitle} hint={listProps.copy.noPointsHint} />;
  return <DetailRows {...listProps} initialScrollTopPx={listProps.initialScrollTopPx} onScrollChange={listProps.onScrollChange} />;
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

function DetailSurface(props: BangumiDetailViewProps & Readonly<{ selected: ReadonlySet<string>; onToggle: (pointId: string) => void }>) {
  return (
    <div style={hueStyle(props.hueDegrees)} className={cn("bangumi-hue-surface flex w-full flex-col gap-4", props.className)}>
      <DetailHeader hueDegrees={props.hueDegrees} copy={props.copy} count={props.rows.length} />
      <DetailBody {...detailBodyProps(props, props.selected, props.onToggle)} />
      <DetailFooter {...props} />
    </div>
  );
}

export function BangumiDetailView(props: BangumiDetailViewProps) {
  const selected = useMemo(() => new Set(props.selectedPointIds), [props.selectedPointIds]);
  const onToggle = useToggleSelection(props.selectedPointIds, props.onSelectionChange);
  return <DetailSurface {...props} selected={selected} onToggle={onToggle} />;
}
