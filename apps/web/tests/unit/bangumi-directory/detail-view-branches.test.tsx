/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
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
