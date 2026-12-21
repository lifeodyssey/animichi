import { describe, expect, it } from "vitest";
import {
  VIRTUAL_OVERSCAN_ROWS,
  VIRTUAL_ROW_HEIGHT_PX,
  virtualWindowFor,
  windowRowCount,
} from "../../../src/features/bangumi-directory";

describe("virtualWindowFor — fixed-row windowing arithmetic", () => {
  it("at the top of a list the window starts at zero with the overscan", () => {
    const win = virtualWindowFor(200, 0, 560);
    expect(win.startIndex).toBe(0);
    // 560/56 = 10 visible rows + overscan 4 = 14 rendered rows
    expect(win.endIndex - win.startIndex).toBe(10 + VIRTUAL_OVERSCAN_ROWS);
    expect(win.offsetTopPx).toBe(0);
  });

  it("scrolled mid-list the window slides with overscan on both sides", () => {
    const scrollTop = 50 * VIRTUAL_ROW_HEIGHT_PX;
    const win = virtualWindowFor(200, scrollTop, 560);
    expect(win.startIndex).toBe(50 - VIRTUAL_OVERSCAN_ROWS);
    expect(win.endIndex).toBe(50 + 10 + VIRTUAL_OVERSCAN_ROWS);
    expect(win.offsetTopPx).toBe(win.startIndex * VIRTUAL_ROW_HEIGHT_PX);
    expect(win.endIndex - win.startIndex).toBeLessThan(200);
  });

  it("never overruns the list bounds at either end", () => {
    const last = virtualWindowFor(200, 200 * VIRTUAL_ROW_HEIGHT_PX, 560);
    expect(last.endIndex).toBe(200);
    const first = virtualWindowFor(40, -100, 560);
    expect(first.startIndex).toBe(0);
    expect(first.offsetTopPx).toBe(0);
  });

  it("the total height is conserved: offset plus rows never exceed the full list", () => {
    const win = virtualWindowFor(173, 30 * VIRTUAL_ROW_HEIGHT_PX, 560);
    expect(win.totalHeightPx).toBe(173 * VIRTUAL_ROW_HEIGHT_PX);
    expect(win.offsetTopPx + windowRowCount(win) * VIRTUAL_ROW_HEIGHT_PX).toBeLessThanOrEqual(win.totalHeightPx);
  });

  it("a degenerate zero-height viewport still renders the overscan around the scroll top", () => {
    const win = virtualWindowFor(100, 0, 0);
    expect(win.endIndex).toBeGreaterThan(0);
    expect(windowRowCount(win)).toBe(VIRTUAL_OVERSCAN_ROWS);
  });

  it("an empty list renders nothing", () => {
    const win = virtualWindowFor(0, 0, 560);
    expect(windowRowCount(win)).toBe(0);
    expect(win.totalHeightPx).toBe(0);
  });
});

describe("windowRowCount", () => {
  it("counts the rendered rows in the window", () => {
    expect(windowRowCount(virtualWindowFor(200, 0, 560))).toBe(14);
  });
});
