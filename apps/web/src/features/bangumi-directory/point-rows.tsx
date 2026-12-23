/**
 * `point-rows.tsx` — the row presentation and windowing plumbing of the
 * Bangumi Point directory, extracted from the view so each file stays inside
 * the repo's file ceiling. Everything here is pure presentation: immutable
 * rows, a selection set and callbacks. Two facts shape the rows:
 *
 * - The selection circle is a crisp 20px ring that fills with the Bangumi
 *   accent and a check when picked — small faint dots read as decoration,
 *   and selection is not decoration.
 * - Rows divide by hairlines, flat on the washi ground; virtualization never
 *   changes their semantics (same listitem role, positions and button).
 */

import { Fragment, useEffect } from "react";
import type { CSSProperties, ReactNode, UIEvent } from "react";
import { cn } from "../../lib/utils";
import { VIRTUAL_ROW_HEIGHT_PX } from "./lib/constants";
import { hueStyle } from "./HueAccent";
import { placeLang } from "../../lib/text-script";
import type { DirectoryCopy, DirectoryPointRow } from "./lib/types";
import { useVirtualRows } from "./use-virtual-rows";

const ROW_BUTTON_BASE =
  "v4-focus-ring flex h-full w-full items-center rounded-xl px-3 text-left"
  + " transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none"
  + " disabled:cursor-not-allowed disabled:opacity-50";

function rowButtonClass(selected: boolean): string {
  return cn(ROW_BUTTON_BASE, selected ? "bg-inari-soft" : "hover:bg-surface-subtle active:bg-surface-subtle");
}

function selectionDotClass(selected: boolean): string {
  return cn(
    "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none",
    selected ? "border-inari bg-inari" : "border-ink-secondary/60 bg-transparent",
  );
}

/** The crisp check a picked row carries inside its 20px accent circle. */
function SelectionCheck() {
  return (
    <svg aria-hidden="true" viewBox="0 0 12 12" className="h-3 w-3 text-on-inari" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 6.5 4.8 8.8 9.5 3.8" />
    </svg>
  );
}

function absoluteRowStyle(topPx: number): CSSProperties {
  return { transform: `translateY(${String(topPx)}px)`, height: `${String(VIRTUAL_ROW_HEIGHT_PX)}px` };
}

function pointRowFacts(row: DirectoryPointRow, copy: DirectoryCopy): readonly ReactNode[] {
  const facts: ReactNode[] = [];
  if (row.episode !== undefined) facts.push(copy.episodeLabel(row.episode));
  if (row.city !== undefined) facts.push(<span lang={placeLang(row.city)}>{row.city}</span>);
  return facts;
}

function PointRowMeta({ row, copy }: Readonly<{ row: DirectoryPointRow; copy: DirectoryCopy }>) {
  const facts = pointRowFacts(row, copy);
  if (facts.length === 0) return null;
  return (
    <span className="truncate text-caption text-ink-secondary">
      {facts.map((fact, index) => <Fragment key={index}>{index === 0 ? null : " · "}{fact}</Fragment>)}
    </span>
  );
}

function PointRowText({ row, copy }: Readonly<{ row: DirectoryPointRow; copy: DirectoryCopy }>) {
  return (
    <span className="flex min-w-0 flex-col">
      <span lang="ja" className="truncate text-body font-medium text-ink">{row.name}</span>
      <PointRowMeta row={row} copy={copy} />
    </span>
  );
}

function PointThumb({ row, hueDegrees }: Readonly<{ row: DirectoryPointRow; hueDegrees?: number }>) {
  if (row.screenshotUrl !== undefined && row.screenshotUrl !== "") {
    return <span className="photo-frame block h-[34px] w-12 shrink-0 rounded-[4px] bg-surface-subtle"><img src={row.screenshotUrl} alt="" className="block size-full object-cover" /></span>;
  }
  return <span aria-hidden="true" style={hueDegrees === undefined ? undefined : hueStyle(hueDegrees)} className="photo-frame block h-[34px] w-12 shrink-0 rounded-[4px] bg-bangumi opacity-75" />;
}

function PointRowContent({ row, copy, selected, hueDegrees }: Readonly<{ row: DirectoryPointRow; copy: DirectoryCopy; selected: boolean; hueDegrees?: number }>) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-3">
      <span aria-hidden="true" className={selectionDotClass(selected)}>{selected ? <SelectionCheck /> : null}</span>
      <PointThumb row={row} hueDegrees={hueDegrees} />
      <PointRowText row={row} copy={copy} />
    </span>
  );
}

function PointRowButton(props: Readonly<{ row: DirectoryPointRow; copy: DirectoryCopy; selected: boolean; disabled: boolean; hueDegrees?: number; onToggle: () => void }>) {
  return (
    <button type="button" aria-pressed={props.selected} disabled={props.disabled} onClick={props.onToggle} className={rowButtonClass(props.selected)}>
      <PointRowContent row={props.row} copy={props.copy} selected={props.selected} hueDegrees={props.hueDegrees} />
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
  readonly hueDegrees?: number;
  readonly onToggle: (pointId: string) => void;
}

function shellFrame(virtual: boolean, position: number): { className?: string; style: CSSProperties } {
  if (!virtual) return { style: { height: `${String(VIRTUAL_ROW_HEIGHT_PX)}px` } };
  return { className: "absolute inset-x-0 top-0", style: absoluteRowStyle((position - 1) * VIRTUAL_ROW_HEIGHT_PX) };
}

/** One directory row with identical semantics in both list modes: the shell
 * carries the listitem role and position facts, the button the interaction. */
function RowShell({ row, copy, totalRows, position, selected, full, virtual, hueDegrees, onToggle }: RowShellProps) {
  const frame = shellFrame(virtual, position);
  return (
    <div role="listitem" aria-setsize={totalRows} aria-posinset={position} className={frame.className} style={frame.style}>
      <PointRowButton row={row} copy={copy} selected={selected.has(row.pointId)} disabled={!selected.has(row.pointId) && full} hueDegrees={hueDegrees} onToggle={() => { onToggle(row.pointId); }} />
    </div>
  );
}

export interface ListSharedProps {
  readonly rows: readonly DirectoryPointRow[];
  readonly copy: DirectoryCopy;
  readonly selected: ReadonlySet<string>;
  readonly full: boolean;
  readonly hueDegrees?: number;
  readonly onToggle: (pointId: string) => void;
}

export function FlatPointList({ rows, copy, selected, full, hueDegrees, onToggle }: ListSharedProps) {
  return (
    <div role="list" aria-label={copy.directoryHeading} className="flex w-full flex-col divide-y divide-hairline" data-testid="point-directory-scroll">
      {rows.map((row, index) => (
        <RowShell key={row.pointId} row={row} copy={copy} totalRows={rows.length} position={index + 1} selected={selected} full={full} virtual={false} hueDegrees={hueDegrees} onToggle={onToggle} />
      ))}
    </div>
  );
}

export interface VirtualListProps extends ListSharedProps {
  readonly initialScrollTopPx: number;
  readonly onScrollChange?: ((scrollTopPx: number) => void) | undefined;
}

/* Restoring a position must restore the rendered slice, not only the DOM
 * property: writing `scrollTop` without firing the metrics update would pin
 * the window at row 0 until the visitor scrolls. The assignment fires the
 * scroll event in real browsers, but the state is seeded synchronously first
 * so even one frame never paints the wrong rows. */
function useRestoredScroll(binding: ReturnType<typeof useVirtualRows>, initialScrollTopPx: number): void {
  const { containerRef, onScroll } = binding;
  useEffect(() => {
    const element = containerRef.current;
    if (element === null || initialScrollTopPx <= 0) return;
    element.scrollTop = initialScrollTopPx;
    onScroll({ currentTarget: element } as UIEvent<HTMLDivElement>);
  }, [containerRef, onScroll, initialScrollTopPx]);
}

function WindowRows({ rows, copy, selected, full, hueDegrees, onToggle, window }: ListSharedProps & Readonly<{ window: { startIndex: number; endIndex: number } }>) {
  return (
    <>
      {rows.slice(window.startIndex, window.endIndex).map((row, index) => (
        <RowShell key={row.pointId} row={row} copy={copy} totalRows={rows.length} position={window.startIndex + index + 1} selected={selected} full={full} virtual hueDegrees={hueDegrees} onToggle={onToggle} />
      ))}
    </>
  );
}

interface ScrollWindowProps extends VirtualListProps {
  readonly binding: ReturnType<typeof useVirtualRows>;
  readonly handleScroll: (event: UIEvent<HTMLDivElement>) => void;
}

/* The shell's fixed chrome the list must leave room for: vertical padding
 * (2 × 32px), the header row, the selection bar and the gaps between them.
 * With that allowance the window fills exactly the space between header and
 * bar — the bar never floats mid-viewport, and the trailing padding keeps
 * the final row's hairline from slicing its glyph line at rest. */
const VIEWPORT_CHROME_ALLOWANCE_PX = 224;

function scrollViewportStyle(): CSSProperties {
  return { maxHeight: `calc(100dvh - ${String(VIEWPORT_CHROME_ALLOWANCE_PX)}px)` };
}

function ScrollWindow({ rows, copy, selected, full, onToggle, binding, handleScroll }: ScrollWindowProps) {
  const spacerStyle: CSSProperties = { height: `${String(binding.window.totalHeightPx)}px` };
  return (
    <div ref={binding.containerRef} onScroll={handleScroll} className="relative min-h-0 w-full flex-1 overflow-y-auto overscroll-contain pb-4" style={scrollViewportStyle()} data-testid="point-directory-scroll">
      <div role="list" aria-label={copy.directoryHeading} className="relative w-full divide-y divide-hairline" style={spacerStyle}>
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

export function VirtualPointList(props: VirtualListProps) {
  const binding = useVirtualRows(props.rows.length);
  useRestoredScroll(binding, props.initialScrollTopPx);
  const handleScroll = useWindowedScroll(binding, props.onScrollChange);
  return <ScrollWindow {...props} binding={binding} handleScroll={handleScroll} />;
}
