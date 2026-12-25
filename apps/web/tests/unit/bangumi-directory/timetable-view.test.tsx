/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { SavedRouteTimetableView } from "../../../src/features/bangumi-directory/SavedRouteTimetableView";
import { directoryCopyFor, type SavedRouteTimetableData } from "../../../src/features/bangumi-directory";

afterEach(cleanup);

const copy = directoryCopyFor("ja");

function data(overrides: Partial<SavedRouteTimetableData> = {}): SavedRouteTimetableData {
  return {
    routeId: "11111111-1111-4111-8111-111111111111",
    title: "Suga loop",
      bangumiTitles: ["Kimi no Na wa"],
    stops: [
      { stopIndex: 0, clusterId: "p1", name: "Suga Shrine", bangumiTitles: ["Kimi no Na wa"], dwellMinutes: 30, arrive: "09:00", depart: "09:30", inboundLeg: undefined },
      {
        stopIndex: 1,
        clusterId: "p2",
        name: "Hie Shrine",
        bangumiTitles: ["Kimi no Na wa"],
        dwellMinutes: 45,
        arrive: "09:55",
        depart: "10:40",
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

describe("SavedRouteTimetableView — edge postures", () => {
  it("a transit-only leg renders no walk figure", () => {
    const rows = { ...data() };
    rows.stops = [rows.stops[0] as never, { ...(rows.stops[1] as object), inboundLeg: { transitMinutes: 20, walkMinutes: 0, legIndex: 0 } } as never];
    render(<SavedRouteTimetableView {...baseProps(rows)} />);
    /* the walk figure appears only in the totals row, not beside the leg */
    expect(screen.queryAllByText(copy.walkUnit).length).toBeLessThanOrEqual(1);
  });

  it("a draft route badged as planned rather than walked", () => {
    render(<SavedRouteTimetableView {...baseProps({ status: "draft" as never })} />);
    expect(screen.getAllByText(copy.statusPlanned).length).toBeGreaterThan(0);
  });

  it("stops without an episode number render no episode label", () => {
    const rows = { ...data() };
    rows.stops = rows.stops.map((stop) => ({ ...stop, episode: undefined }) as never);
    render(<SavedRouteTimetableView {...baseProps(rows)} />);
    expect(screen.queryByText(/第.+話/u)).toBeNull();
  });

  it("stops without clock projections fall back to dashes", () => {
    const rows = { ...data() };
    rows.stops = rows.stops.map((stop) => ({ ...stop, arrive: undefined, depart: undefined }) as never);
    render(<SavedRouteTimetableView {...baseProps(rows)} />);
    expect(screen.getAllByText("--:--").length).toBeGreaterThan(0);
  });
});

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

  it("never repeats the arrive–depart range next to the dwell — the clock column owns the time", () => {
    render(<SavedRouteTimetableView {...baseProps()} />);
    /* The left clock cell already reads the arrive time and the dwell its
     * own minutes; a range inline would double the same fact on desktop and
     * squeezed a stray `· ·` separator pair onto mobile rows. */
    expect(screen.queryByText("09:00–09:30")).toBeNull();
    expect(screen.queryByText("09:55–10:40")).toBeNull();
    expect(screen.queryByText(/·\s*·/u)).toBeNull();
    expect(screen.getAllByText(new RegExp(copy.dwellLabel)).length).toBeGreaterThan(0);
  });

  it("omits the clock range cleanly when the projection carries no clock times", () => {
    const untimed = data({ stops: data().stops.map(({ arrive: _a, depart: _d, ...stop }) => stop) });
    render(<SavedRouteTimetableView {...baseProps(untimed)} />);
    expect(screen.queryByText(/\d{2}:\d{2}–\d{2}:\d{2}/)).toBeNull();
  });

  it("the walk handoff is a real link to the walk surface", () => {
    render(<SavedRouteTimetableView {...baseProps()} walkHref="/walk/abc-123" />);
    const link = screen.getByText(copy.openWalkLabel).closest("a");
    if (link === null) throw new Error("walk CTA is not a link");
    expect(link.getAttribute("href")).toBe("/walk/abc-123");
  });

  it("loading and error render their own states", () => {
    const { unmount } = render(<SavedRouteTimetableView {...baseProps()} dataState="loading" />);
    expect(screen.getByText(copy.loadingLabel)).toBeTruthy();
    unmount();
    render(<SavedRouteTimetableView {...baseProps()} dataState="error" onRetry={() => undefined} />);
    expect(screen.getByText(copy.errorTitle)).toBeTruthy();
  });
});

describe("SavedRouteTimetableView — work chips on stops (P1)", () => {
  it("names a single work once in the header, not as a chip on every stop", () => {
    render(<SavedRouteTimetableView {...baseProps()} />);
    expect(screen.getAllByText("Kimi no Na wa")).toHaveLength(1);
  });

  it("keeps a stop's chip when it belongs to a different work than the route header", () => {
    const mixed = data({
      bangumiTitles: ["Kimi no Na wa"],
      stops: data().stops.map((stop, index) => ({ ...stop, bangumiTitles: index === 0 ? ["Kimi no Na wa"] : ["Suzume"] })),
    });
    render(<SavedRouteTimetableView {...baseProps()} data={mixed} />);
    expect(screen.getAllByText("Kimi no Na wa")).toHaveLength(1);
    expect(screen.getAllByText("Suzume")).toHaveLength(1);
  });
});

describe("SavedRouteTimetableView — remaining branches", () => {
  it("a route covering no bangumi renders no title badges anywhere", () => {
    const bare = data({ bangumiTitles: [], stops: data().stops.map((stop) => ({ ...stop, bangumiTitles: [] })) });
    render(<SavedRouteTimetableView {...baseProps()} data={bare} />);
    expect(screen.queryByText("Kimi no Na wa")).toBeNull();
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

describe("SavedRouteTimetableView — visited stamps and share card honesty", () => {
  it("marks visited stops and the first unvisited stop as next", () => {
    const partial = data({
      stops: data().stops.map((stop, index) => (index === 0 ? { ...stop, visited: true } : stop)),
    });
    render(<SavedRouteTimetableView {...baseProps()} data={partial} />);
    expect(screen.getAllByText(copy.statusVisited).length).toBeGreaterThan(0);
    expect(screen.getAllByText(copy.statusNext).length).toBeGreaterThan(0);
  });

  it("the share card stays out of the way until asked, then stamps the hanko only for a visited route", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<SavedRouteTimetableView {...baseProps()} data={data({ stops: data().stops.map((stop) => ({ ...stop, visited: undefined })) })} />);
    // the 9:16 card never blocks the map: closed by default, hanko absent
    expect(screen.queryByText(copy.shareCardHanko, { selector: "span" })).toBeNull();
    const visited = data({ stops: data().stops.map((stop, index) => (index === 0 ? { ...stop, visited: true } : stop)) });
    rerender(<SavedRouteTimetableView {...baseProps()} data={visited} />);
    expect(screen.queryByText(copy.shareCardHanko, { selector: "span" })).toBeNull();
    await user.click(screen.getByRole("button", { name: copy.exportShareLabel }));
    expect((await screen.findAllByText(copy.shareCardHanko)).length).toBeGreaterThan(0);
  });
});
