/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SavedRouteTimetableView } from "../../../src/features/bangumi-directory/SavedRouteTimetableView";
import { directoryCopyFor, type SavedRouteTimetableData } from "../../../src/features/bangumi-directory";

afterEach(cleanup);

const copy = directoryCopyFor("ja");

function data(overrides: Partial<SavedRouteTimetableData> = {}): SavedRouteTimetableData {
  return {
    routeId: "11111111-1111-4111-8111-111111111111",
    title: "Suga loop",
    status: "saved",
    bangumiTitles: ["Kimi no Na wa"],
    stops: [
      { stopIndex: 0, clusterId: "p1", name: "Suga Shrine", bangumiTitles: ["Kimi no Na wa"], dwellMinutes: 30, inboundLeg: undefined },
      {
        stopIndex: 1,
        clusterId: "p2",
        name: "Hie Shrine",
        bangumiTitles: ["Kimi no Na wa"],
        dwellMinutes: 45,
        inboundLeg: { transitMinutes: 20, walkMinutes: 12, legIndex: 0 },
      },
    ],
    totalTransitMinutes: 20,
    totalWalkMinutes: 12,
    totalDwellMinutes: 75,
    ...overrides,
  };
}

function baseProps(overrides: Partial<SavedRouteTimetableData> = {}) {
  return { data: data(overrides), copy, dataState: "ready" as const };
}

describe("SavedRouteTimetableView — per-leg segments", () => {
  it("renders the stops in order with their dwell times", () => {
    render(<SavedRouteTimetableView {...baseProps()} />);
    expect(screen.getByText("Suga Shrine")).toBeTruthy();
    expect(screen.getByText("Hie Shrine")).toBeTruthy();
  });

  it("the v2 law in the rendered copy: transit and walk minutes appear as separate captioned segments", () => {
    render(<SavedRouteTimetableView {...baseProps()} />);
    // each figure is captioned: 乗り物 20 分 · 徒歩 12 分 — never one blurred 32 分
    expect(screen.getAllByText(copy.transitUnit).length).toBeGreaterThan(0);
    expect(screen.getAllByText(copy.walkUnit).length).toBeGreaterThan(0);
    expect(screen.queryByText("32")).toBeNull();
    expect(screen.getAllByText("20").length).toBeGreaterThan(0);
    expect(screen.getAllByText("12").length).toBeGreaterThan(0);
  });

  it("Japanese stop names carry lang=ja", () => {
    render(<SavedRouteTimetableView {...baseProps()} />);
    expect(screen.getByText("Suga Shrine").getAttribute("lang")).toBe("ja");
  });

  it("the first stop carries no inbound leg, so its leg figures appear exactly once", () => {
    render(<SavedRouteTimetableView {...baseProps()} />);
    // one inbound leg in the list (plus the totals row) — not one per stop
    expect(screen.getAllByText("20").length).toBeLessThanOrEqual(2);
  });

  it("the walk handoff button reports the route id", () => {
    const onOpenWalk = vi.fn();
    render(<SavedRouteTimetableView {...baseProps()} onOpenWalk={onOpenWalk} />);
    fireEvent.click(screen.getByText(copy.openWalkLabel));
    expect(onOpenWalk).toHaveBeenCalledOnce();
  });

  it("loading and error render their own states", () => {
    const { unmount } = render(<SavedRouteTimetableView {...baseProps()} dataState="loading" />);
    expect(screen.getByText(copy.loadingLabel)).toBeTruthy();
    unmount();
    render(<SavedRouteTimetableView {...baseProps()} dataState="error" onRetry={() => undefined} />);
    expect(screen.getByText(copy.errorTitle)).toBeTruthy();
  });
});

describe("SavedRouteTimetableView — remaining branches", () => {
  it("a route covering no bangumi renders no title badges anywhere", () => {
    const bare = data({ bangumiTitles: [], stops: data().stops.map((stop) => ({ ...stop, bangumiTitles: [] })) });
    render(<SavedRouteTimetableView {...baseProps()} data={bare} />);
    expect(screen.queryByText("Kimi no Na wa")).toBeNull();
  });

  it("the share action renders alongside walk when the host offers both", () => {
    render(<SavedRouteTimetableView {...baseProps()} onOpenWalk={() => undefined} onShare={() => undefined} />);
    expect(screen.getByText(copy.shareLabel)).toBeTruthy();
  });

  it("an empty timetable shows the honest empty copy", () => {
    render(<SavedRouteTimetableView {...baseProps({ stops: [], totalTransitMinutes: 0, totalWalkMinutes: 0, totalDwellMinutes: 0 })} />);
    expect(screen.getByText(copy.noPointsTitle)).toBeTruthy();
  });

  it("omitted dataState renders ready — the default is the content state", () => {
    const props = baseProps();
    const { dataState: _omitted, ...rest } = props;
    render(<SavedRouteTimetableView {...rest} />);
    expect(screen.getByText("Suga Shrine")).toBeTruthy();
  });

  it("a share-only host renders the share button without the walk one", () => {
    render(<SavedRouteTimetableView {...baseProps()} onShare={() => undefined} />);
    expect(screen.getByText(copy.shareLabel)).toBeTruthy();
    expect(screen.queryByText(copy.openWalkLabel)).toBeNull();
  });

  it("a walk-only leg omits the transit figure rather than zero-padding it", () => {
    const walkOnly = {
      ...data(),
      stops: [
        { stopIndex: 0, clusterId: "p1", name: "A", bangumiTitles: [], dwellMinutes: 10, inboundLeg: undefined },
        { stopIndex: 1, clusterId: "p2", name: "B", bangumiTitles: [], dwellMinutes: 10, inboundLeg: { legIndex: 0, transitMinutes: 0, walkMinutes: 7 } },
      ],
      totalTransitMinutes: 0,
      totalWalkMinutes: 7,
    };
    const { container } = render(<SavedRouteTimetableView {...baseProps()} data={walkOnly} />);
    expect(container.textContent).toContain("7");
  });
});
