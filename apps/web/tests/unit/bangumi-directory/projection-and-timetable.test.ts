import type { AnimeOverview, Itinerary, Point, PopularBangumi, SavedRoute, TransitLeg } from "@animichi/contract";
import { describe, expect, it } from "vitest";
import {
  foldLegSegments,
  handoffSearchOf,
  projectCatalogEntries,
  projectCatalogEntry,
  projectDirectoryRows,
  projectTimetable,
  routeBangumiTitles,
} from "../../../src/features/bangumi-directory";
import { bangumiHueFor } from "../../../src/features/itinerary-session/bangumi-hue";

const hueFor = bangumiHueFor;

describe("projectCatalogEntry", () => {
  const row: PopularBangumi = {
    bangumi_id: "12345",
    title: "Kimi no Na wa",
    title_cn: "你的名字",
    cover_url: "https://img.example/c.jpg",
    city: "Hida",
    points_count: 42,
    rating: 8.5,
  };

  it("carries the wire facts into the entry on the zh locale", () => {
    const e = projectCatalogEntry(row, hueFor, "zh");
    expect(e.bangumiId).toBe("12345");
    expect(e.localizedTitle).toBe("你的名字");
    expect(e.pointsCount).toBe(42);
  });

  it("never leaks title_cn onto the ja or en catalog (zero Chinese subtitle leak)", () => {
    expect(projectCatalogEntry(row, hueFor, "ja").localizedTitle).toBeUndefined();
    expect(projectCatalogEntry(row, hueFor, "en").localizedTitle).toBeUndefined();
    expect(projectCatalogEntry(row, hueFor).localizedTitle).toBeUndefined();
  });

  it("drops empty wire strings to undefined", () => {
    const e = projectCatalogEntry({ ...row, cover_url: "", city: "", title_cn: "" }, hueFor, "zh");
    expect(e.city).toBeUndefined();
    expect(e.localizedTitle).toBeUndefined();
  });

  it("derives the hue deterministically from the bangumi id", () => {
    expect(projectCatalogEntry(row, hueFor).hueDegrees).toBe(hueFor("12345"));
    expect(hueFor("12345")).toBe(hueFor("12345"));
    expect(hueFor("12345")).not.toBe(hueFor("99999"));
  });

  it("anchors canonical signature works to their artboard hues", () => {
    expect(hueFor("2800")).toBe(202);
    expect(hueFor("115908")).toBe(202);
    expect(hueFor("eupho")).toBe(202);
    expect(hueFor("160209")).toBe(250);
    expect(hueFor("kimi")).toBe(250);
    expect(hueFor("207195")).toBe(148);
    expect(hueFor("yuru")).toBe(148);
  });
});

describe("projectDirectoryRows", () => {
  it("projects the directory points of the overview verbatim", () => {
    const overview: AnimeOverview = {
      bangumi_id: "1",
      circles: [],
      scenes: [],
      sample_itineraries: [],
      points_length: 1,
      points: [
        { id: "p1", name: "Shrine", screenshot_url: null, episode: 3, time_seconds: 820, lat: 35.1, lng: 136.2, city: "Hida" },
      ],
    };
    expect(projectDirectoryRows(overview)).toEqual([
      { pointId: "p1", name: "Shrine", episode: 3, timeSeconds: 820, city: "Hida", latitude: 35.1, longitude: 136.2 },
    ]);
  });
});

describe("projection branch coverage", () => {
  it("a row whose city is null projects no region", () => {
    const row: PopularBangumi = { bangumi_id: "1", title: "T", title_cn: "cn", cover_url: "u", city: null, points_count: 1, rating: null };
    expect(projectCatalogEntry(row, hueFor).city).toBeUndefined();
  });

  it("a directory point without episode/time projects undefined, and absent points project empty", () => {
    const overview: AnimeOverview = {
      bangumi_id: "1", circles: [], scenes: [], sample_itineraries: [], points_length: 1,
      points: [{ id: "p1", name: "N", screenshot_url: null, episode: null, time_seconds: null, lat: 1, lng: 2 }],
    };
    const [row] = projectDirectoryRows(overview);
    expect(row?.episode).toBeUndefined();
    expect(row?.timeSeconds).toBeUndefined();
    expect(row?.city).toBeUndefined();
    const noPoints: AnimeOverview = { ...overview, points: undefined };
    expect(projectDirectoryRows(noPoints)).toEqual([]);
  });

  it("projectCatalogEntries preserves wire order", () => {
    const rows: PopularBangumi[] = [
      { bangumi_id: "1", title: "A", title_cn: "", cover_url: "", city: "", points_count: 1, rating: 1 },
      { bangumi_id: "2", title: "B", title_cn: "", cover_url: "", city: "", points_count: 2, rating: 2 },
    ];
    expect(projectCatalogEntries(rows, hueFor).map((entry) => entry.bangumiId)).toEqual(["1", "2"]);
  });
});

describe("handoffSearchOf", () => {
  it("serializes the selection order into the chat search triple", () => {
    expect(handoffSearchOf({ bangumiId: "123", pointIds: ["p2", "p1"] })).toEqual({
      bangumiId: "123",
      pointIds: "p2,p1",
    });
  });
});

function stop(clusterId: string, name: string, dwell = 30): Itinerary["timed_itinerary"]["stops"][number] {
  return { cluster_id: clusterId, name, arrive: "09:00", depart: "09:30", dwell_minutes: dwell, lat: 1, lng: 1, photo_count: 0 };
}

function leg(from: string, to: string, mode: TransitLeg["mode"], minutes: number): TransitLeg {
  return { from_id: from, to_id: to, mode, duration_minutes: minutes, distance_m: minutes * 100 };
}

describe("foldLegSegments — the v2 law: transit and walk never sum", () => {
  it("collects a mixed hop into separate transit and walk minutes", () => {
    const legs = [leg("a", "b", "walk", 8), leg("b", "c", "transit", 22)];
    expect(foldLegSegments(legs)).toEqual({ transitMinutes: 22, walkMinutes: 8 });
  });

  it("every transit segment folds into transit minutes only, never summed with walk", () => {
    const folded = foldLegSegments([leg("a", "b", "transit", 30), leg("b", "c", "walk", 5)]);
    expect(folded?.transitMinutes).toBe(30);
    expect(folded?.walkMinutes).toBe(5);
    expect(folded?.transitMinutes).not.toBe(35);
  });

  it("no segments means no leg at all, not a zero leg", () => {
    expect(foldLegSegments([])).toBeUndefined();
  });
});

const ROUTE: SavedRoute = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Suga loop",
  point_ids: ["p1", "p2"],
  status: "saved",
  saved_at: "2026-07-18T00:00:00.000Z",
  updated_at: "2026-07-18T00:00:00.000Z",
};

function point(id: string, bangumiTitle: string): Point {
  return {
    id,
    name: id,
    bangumi_id: "1001",
    screenshot_url: "https://img.example/p.jpg",
    latitude: 1,
    longitude: 1,
    title: bangumiTitle,
  };
}

function itineraryWith(legs: readonly TransitLeg[]): Itinerary {
  return {
    ordered_points: [point("p1", "Kimi no Na wa"), point("p2", "Kimi no Na wa")],
    point_count: 2,
    timed_itinerary: {
      stops: [stop("p1", "A"), stop("p2", "B", 45)],
      legs: [...legs],
      total_minutes: 0,
      total_distance_m: 0,
    },
  };
}

describe("projectTimetable", () => {
  it("projects one timetable stop per timed stop with its dwell and inbound leg", () => {
    const data = projectTimetable(ROUTE, itineraryWith([leg("p1", "p2", "transit", 20), leg("p1", "p2", "walk", 12)]));
    expect(data.title).toBe("Suga loop");
    expect(data.stops).toHaveLength(2);
    expect(data.stops[0]?.inboundLeg).toBeUndefined();
    expect(data.stops[1]?.inboundLeg?.transitMinutes).toBe(20);
    expect(data.stops[1]?.inboundLeg?.walkMinutes).toBe(12);
    expect(data.stops[1]?.dwellMinutes).toBe(45);
    expect(data.stops[1]?.arrive).toBe("09:00");
    expect(data.stops[1]?.depart).toBe("09:30");
  });

  it("totals transit and walk separately across the whole route", () => {
    const data = projectTimetable(ROUTE, itineraryWith([leg("p1", "p2", "transit", 20), leg("p1", "p2", "walk", 12)]));
    expect(data.totalTransitMinutes).toBe(20);
    expect(data.totalWalkMinutes).toBe(12);
    expect(data.totalDwellMinutes).toBe(75);
  });

  it("collects the distinct bangumi titles of the route in order", () => {
    const itinerary = itineraryWith([]);
    expect(routeBangumiTitles(itinerary.ordered_points)).toEqual(["Kimi no Na wa"]);
    expect(projectTimetable(ROUTE, itinerary).bangumiTitles).toEqual(["Kimi no Na wa"]);
  });

  it("empty legs yield a stop list with no inbound segments", () => {
    expect(projectTimetable(ROUTE, itineraryWith([])).stops[0]?.inboundLeg).toBeUndefined();
  });
});
