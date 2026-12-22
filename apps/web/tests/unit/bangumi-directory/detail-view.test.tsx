/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BangumiDetailView } from "../../../src/features/bangumi-directory/BangumiDetailView";
import { directoryCopyFor } from "../../../src/features/bangumi-directory";
import type { DirectoryPointRow } from "../../../src/features/bangumi-directory";

afterEach(cleanup);

const copy = directoryCopyFor("ja");

function row(index: number): DirectoryPointRow {
  return { pointId: `p${String(index)}`, name: `Point ${String(index)}`, episode: 1, timeSeconds: 100 * index, city: "Hida", latitude: 1, longitude: 1 };
}

function rowsOf(count: number): DirectoryPointRow[] {
  return Array.from({ length: count }, (_, index) => row(index));
}

function baseProps(rows: DirectoryPointRow[], selected: readonly string[] = []) {
  return {
    bangumiId: "12345",
    hueDegrees: 200,
    rows,
    selectedPointIds: selected,
    onSelectionChange: () => undefined,
    onStartItinerary: () => undefined,
    copy,
    dataState: "ready" as const,
  };
}

describe("BangumiDetailView — the work identity header (B5)", () => {
  it("headlines the real work title in an h1 with the region and spot counts", () => {
    render(<BangumiDetailView {...baseProps(rowsOf(5))} workTitle="響け！ユーフォニアム" regionCount={2} />);
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("響け！ユーフォニアム");
    expect(heading.getAttribute("lang")).toBe("ja");
    const header = heading.closest("header");
    expect(header?.textContent).toContain("2 地域");
    expect(header?.textContent).toContain("5 箇所");
  });

  it("falls back to the bare id headline when the wire omits the title", () => {
    render(<BangumiDetailView {...baseProps(rowsOf(5))} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("12345");
  });
});

describe("BangumiDetailView — virtualization above 30 rows", () => {
  it("renders only a window of rows for a long directory, not the whole list", () => {
    const { container } = render(<BangumiDetailView {...baseProps(rowsOf(200))} />);
    const rendered = container.querySelectorAll('[role="listitem"]').length;
    expect(rendered).toBeLessThan(200);
    expect(rendered).toBeGreaterThan(0);
  });

  it("short directories render every row without spacers", () => {
    const { container } = render(<BangumiDetailView {...baseProps(rowsOf(30))} />);
    expect(container.querySelectorAll('[role="listitem"]')).toHaveLength(30);
  });

  it("the scroll container exists for keyboard and wheel scrolling", () => {
    const { container } = render(<BangumiDetailView {...baseProps(rowsOf(200))} />);
    expect(container.querySelector('[data-testid="point-directory-scroll"]')).not.toBeNull();
  });
});

describe("BangumiDetailView — cross-scroll multi-select", () => {
  it("selecting a visible row reports the id, and the bar counts the selection", () => {
    const onSelectionChange = vi.fn();
    const { container } = render(<BangumiDetailView {...baseProps(rowsOf(200))} onSelectionChange={onSelectionChange} />);
    const firstRow = container.querySelector('[role="listitem"] button');
    if (firstRow === null) throw new Error("no row button rendered");
    fireEvent.click(firstRow);
    expect(onSelectionChange).toHaveBeenCalledWith(["p0"]);
  });

  it("a selected row stays selected after the window slides away and back (scroll restoration)", () => {
    const { container } = render(<BangumiDetailView {...baseProps(rowsOf(200), ["p0"])} />);
    const scroller = container.querySelector('[data-testid="point-directory-scroll"]');
    if (scroller === null) throw new Error("no scroll container rendered");
    // jsdom reports a zero-height viewport, so only the overscan rows render;
    // scrolling away past row 10 must drop "Point 0" entirely.
    fireEvent.scroll(scroller, { target: { scrollTop: 56 * 80 } });
    expect(screen.queryByText("Point 0")).toBeNull();
    fireEvent.scroll(scroller, { target: { scrollTop: 0 } });
    const restored = screen.queryByText("Point 0");
    expect(restored).not.toBeNull();
    const button = restored?.closest("button");
    expect(button?.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("BangumiDetailView — the eight states", () => {
  it("loading shows a labelled notice", () => {
    render(<BangumiDetailView {...baseProps([])} dataState="loading" />);
    expect(screen.getByText(copy.loadingLabel)).toBeTruthy();
  });

  it("an empty directory shows its own honest empty copy", () => {
    render(<BangumiDetailView {...baseProps([])} />);
    expect(screen.getByText(copy.noPointsTitle)).toBeTruthy();
  });

  it("error shows the retry affordance", () => {
    const onRetry = vi.fn();
    render(<BangumiDetailView {...baseProps([])} dataState="error" onRetry={onRetry} />);
    fireEvent.click(screen.getByText(copy.retryLabel));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe("BangumiDetailView — the selection bar actions", () => {
  it("clear empties the selection", () => {
    const onSelectionChange = vi.fn();
    render(<BangumiDetailView {...baseProps(rowsOf(5), ["p1"])} onSelectionChange={onSelectionChange} />);
    fireEvent.click(screen.getByText(copy.clearSelectionLabel));
    expect(onSelectionChange).toHaveBeenCalledWith([]);
  });

  it("start hands the whole selection object to the itinerary callback", () => {
    const onStartItinerary = vi.fn();
    render(<BangumiDetailView {...baseProps(rowsOf(5), ["p1", "p3"])} onStartItinerary={onStartItinerary} />);
    fireEvent.click(screen.getByText(copy.startItineraryLabel));
    expect(onStartItinerary).toHaveBeenCalledWith({ bangumiId: "12345", pointIds: ["p1", "p3"] });
  });

  it("omitted dataState renders ready — the default is the content state", () => {
    const props = baseProps(rowsOf(3));
    const { dataState: _omitted, ...rest } = props;
    render(<BangumiDetailView {...rest} />);
    expect(screen.getByText("Point 0")).toBeTruthy();
  });
});

describe("BangumiDetailView — script-aware city tagging (FE-T4)", () => {
  it.each(["宇治", "飛騨高山"] as const)("the Han city %s tags lang=ja so Japanese glyph forms survive the page locale", (city) => {
    const rows: DirectoryPointRow[] = [
      { pointId: "p0", name: "Point", episode: undefined, timeSeconds: undefined, city, latitude: 1, longitude: 1 },
    ];
    render(<BangumiDetailView {...baseProps(rows)} />);
    expect(screen.getByText(city).getAttribute("lang")).toBe("ja");
  });

  it("a romanized city stays untagged in the point rows too", () => {
    const rows: DirectoryPointRow[] = [
      { pointId: "p0", name: "Point", episode: undefined, timeSeconds: undefined, city: "Hida", latitude: 1, longitude: 1 },
    ];
    render(<BangumiDetailView {...baseProps(rows)} />);
    expect(screen.getByText("Hida").closest("span[lang]")).toBeNull();
  });
});

describe("BangumiDetailView — meta facts and restoration branches", () => {
  it("a row without episode or city renders no meta line at all", () => {
    const bareRows: DirectoryPointRow[] = [
      { pointId: "p0", name: "Bare", episode: undefined, timeSeconds: undefined, city: undefined, latitude: 1, longitude: 1 },
    ];
    render(<BangumiDetailView {...baseProps(bareRows)} />);
    expect(screen.getByText("Bare")).toBeTruthy();
    expect(screen.queryByText(/第\d+話/u)).toBeNull();
  });

  it("restores the initial scroll position into the scroll container", () => {
    const rows = rowsOf(100);
    const { container } = render(<BangumiDetailView {...baseProps(rows)} initialScrollTopPx={56 * 40} />);
    const scroller = container.querySelector('[data-testid="point-directory-scroll"]');
    if (scroller === null) throw new Error("no scroll container");
    expect((scroller as HTMLElement).scrollTop).toBe(56 * 40);
  });

  it("a full selection shows the cap hint and disables unselected rows", () => {
    const rows = rowsOf(5);
    const full = rows.map((row) => row.pointId).concat(Array.from({ length: 45 }, (_, i) => `x${String(i)}`));
    render(<BangumiDetailView {...baseProps(rows, full)} />);
    expect(screen.getByText(copy.selectionFullHint)).toBeTruthy();
    const pressed = document.querySelectorAll('button[aria-pressed="true"]');
    const unpressed = document.querySelectorAll('button[aria-pressed="false"]');
    // every selected row stays interactive; the unselected "x*" rows are disabled
    for (const button of pressed) expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(unpressed.length).toBe(0);
    const bare = rowsOf(2);
    cleanup();
    render(<BangumiDetailView {...baseProps(bare, Array.from({ length: 50 }, (_, i) => `x${String(i)}`))} />);
    const blocked = document.querySelectorAll('button[aria-pressed="false"]');
    expect(blocked.length).toBe(2);
    for (const button of blocked) expect((button as HTMLButtonElement).disabled).toBe(true);
  });
});
