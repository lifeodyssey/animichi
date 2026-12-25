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

describe("BangumiDetailView — the scene gallery", () => {
  it("renders every scene card of a long directory inside the grid", () => {
    const { container } = render(<BangumiDetailView {...baseProps(rowsOf(200))} />);
    expect(container.querySelectorAll('[role="listitem"]')).toHaveLength(200);
  });

  it("a card carries the scene cover, the true position facts, and the circular selection indicator", () => {
    const rows: DirectoryPointRow[] = [
      { pointId: "p0", name: "Point 0", episode: 1, timeSeconds: 100, city: "宇治", latitude: 1, longitude: 1, screenshotUrl: "https://cdn.test/scene.jpg" },
    ];
    const { container } = render(<BangumiDetailView {...baseProps(rows)} />);
    const item = container.querySelector('[role="listitem"]');
    expect(item?.getAttribute("aria-setsize")).toBe("1");
    expect(item?.getAttribute("aria-posinset")).toBe("1");
    const img = item?.querySelector("img");
    expect(img?.getAttribute("src")).toBe("https://cdn.test/scene.jpg");
    expect(img?.getAttribute("loading")).toBe("lazy");
  });

  it("a card without a still falls back to the quiet torii tile in the work's hue wash", () => {
    const rows: DirectoryPointRow[] = [
      { pointId: "p0", name: "Point 0", episode: undefined, timeSeconds: undefined, city: undefined, latitude: 1, longitude: 1 },
    ];
    const { container } = render(<BangumiDetailView {...baseProps(rows)} />);
    const img = container.querySelector('[role="listitem"] img');
    expect(img?.getAttribute("src")).toBe("/brand/torii.svg");
  });

  it("the scroll container exists for keyboard and wheel scrolling", () => {
    const { container } = render(<BangumiDetailView {...baseProps(rowsOf(200))} />);
    expect(container.querySelector('[data-testid="point-directory-scroll"]')).not.toBeNull();
  });
});

describe("BangumiDetailView — gallery multi-select", () => {
  it("selecting a scene card reports the id", () => {
    const onSelectionChange = vi.fn();
    const { container } = render(<BangumiDetailView {...baseProps(rowsOf(200))} onSelectionChange={onSelectionChange} />);
    const firstRow = container.querySelector('[role="listitem"] button');
    if (firstRow === null) throw new Error("no row button rendered");
    fireEvent.click(firstRow);
    expect(onSelectionChange).toHaveBeenCalledWith(["p0"]);
  });

  it("a selected card keeps aria-pressed true at any scroll position", () => {
    const { container } = render(<BangumiDetailView {...baseProps(rowsOf(200), ["p0"])} />);
    const scroller = container.querySelector('[data-testid="point-directory-scroll"]');
    if (scroller === null) throw new Error("no scroll container rendered");
    fireEvent.scroll(scroller, { target: { scrollTop: 56 * 80 } });
    fireEvent.scroll(scroller, { target: { scrollTop: 0 } });
    const restored = screen.queryByText("Point 0");
    expect(restored).not.toBeNull();
    const button = restored?.closest("button");
    expect(button?.getAttribute("aria-pressed")).toBe("true");
  });

  it("the selection dock appears only once a scene is picked", () => {
    render(<BangumiDetailView {...baseProps(rowsOf(5))} />);
    expect(screen.queryByText(copy.clearSelectionLabel)).toBeNull();
    cleanup();
    render(<BangumiDetailView {...baseProps(rowsOf(5), ["p1"])} />);
    expect(screen.getByText(copy.clearSelectionLabel)).toBeTruthy();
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
