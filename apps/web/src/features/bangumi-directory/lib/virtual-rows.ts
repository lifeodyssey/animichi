/**
 * Pure fixed-row windowing arithmetic for the virtualized Point directory.
 * Rows are fixed-height by design (`VIRTUAL_ROW_HEIGHT_PX`), so the visible
 * slice is exact integer arithmetic — no measurement, no estimation drift.
 * The hook in `use-virtual-rows.ts` only feeds scroll metrics into these
 * functions; everything here is deterministic and unit-testable without a DOM.
 */

import { VIRTUAL_OVERSCAN_ROWS, VIRTUAL_ROW_HEIGHT_PX } from "./constants";

/** The slice of rows a scroll position renders, half-open `[start, end)`. */
export interface VirtualWindow {
  /** First row index rendered, overscan included. */
  readonly startIndex: number;
  /** One past the last row index rendered, overscan included. */
  readonly endIndex: number;
  /** Pixel offset of `startIndex` from the top of the full list. */
  readonly offsetTopPx: number;
  /** Total pixel height of the full (unwindowed) list — the spacer size. */
  readonly totalHeightPx: number;
}

/** Clamp helper: the window never reaches outside `[0, rowCount]`. */
function clampIndex(value: number, rowCount: number): number {
  return Math.min(Math.max(value, 0), rowCount);
}

/** The render window for one scroll position: the visible rows plus
 * `VIRTUAL_OVERSCAN_ROWS` extra at each end. A degenerate viewport (0 or
 * negative height) still renders the overscan rows around the scroll top, so
 * the list never blanks during measurement. */
function windowBounds(rowCount: number, firstVisible: number, visibleCount: number, overscanRows: number): readonly [startIndex: number, endIndex: number] {
  return [clampIndex(firstVisible - overscanRows, rowCount), clampIndex(firstVisible + visibleCount + overscanRows, rowCount)];
}

function firstVisibleRow(scrollTopPx: number): number {
  return Math.floor(Math.max(scrollTopPx, 0) / VIRTUAL_ROW_HEIGHT_PX);
}

function visibleRowCount(viewportHeightPx: number): number {
  return Math.ceil(Math.max(viewportHeightPx, 0) / VIRTUAL_ROW_HEIGHT_PX);
}

export function virtualWindowFor(
  rowCount: number,
  scrollTopPx: number,
  viewportHeightPx: number,
  overscanRows: number = VIRTUAL_OVERSCAN_ROWS,
): VirtualWindow {
  const [startIndex, endIndex] = windowBounds(rowCount, firstVisibleRow(scrollTopPx), visibleRowCount(viewportHeightPx), overscanRows);
  return { startIndex, endIndex, offsetTopPx: startIndex * VIRTUAL_ROW_HEIGHT_PX, totalHeightPx: rowCount * VIRTUAL_ROW_HEIGHT_PX };
}

/** The largest index the window renders, or -1 when the list is empty. */
export function windowRowCount(window: VirtualWindow): number {
  return Math.max(window.endIndex - window.startIndex, 0);
}
