import { describe, expect, it } from "vitest";
import type { LocationCluster } from "../src/domain/clustering/cluster";
import { buildTimedItinerary } from "../src/domain/itinerary/plan";

// Fixture: three clusters on a meridian near 35.0N, 135.0E.
// Adjacent gap a-b == b-c == 111.1949 m.

interface RawPoint {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
}

function mk(id: string, lat: number, n: number, name: string, lng = 135.0): LocationCluster<RawPoint> {
  return {
    centerLat: lat,
    centerLng: lng,
    points: [{ id, name, latitude: lat, longitude: lng }],
    photoCount: n,
    clusterId: id,
  };
}

const fixture = (): LocationCluster<RawPoint>[] => [
  mk("c", 35.002, 2, "Cafe"),
  mk("a", 35.0, 3, "Shrine"),
  mk("b", 35.001, 1, "Bridge"),
];

describe("buildTimedItinerary — normal pacing, no origin", () => {
  const it_ = buildTimedItinerary(fixture(), { startTime: "09:00", pacing: "normal" });

  it("orders stops a,b,c with detoured walk arrivals", () => {
    expect(it_.stops.map((s) => [s.cluster_id, s.arrive, s.depart, s.dwell_minutes])).toEqual([
      ["a", "09:00", "09:09", 9],
      ["b", "09:11", "09:19", 8],
      ["c", "09:21", "09:29", 8],
    ]);
  });

  it("uses the first point's name as the stop name", () => {
    expect(it_.stops.map((s) => s.name)).toEqual(["Shrine", "Bridge", "Cafe"]);
  });

  it("emits walk legs with detoured duration + raw distance", () => {
    expect(it_.legs).toEqual([
      { from_id: "a", to_id: "b", mode: "walk", duration_minutes: 2, distance_m: 111.2 },
      { from_id: "b", to_id: "c", mode: "walk", duration_minutes: 2, distance_m: 111.2 },
    ]);
  });

  it("matches totals + envelope", () => {
    expect(it_.total_minutes).toBe(29);
    expect(it_.total_distance_m).toBe(222.4);
    expect(it_.spot_count).toBe(3);
    expect(it_.pacing).toBe("normal");
    expect(it_.start_time).toBe("09:00");
  });

  it("has monotonically non-decreasing arrive/depart times", () => {
    const times = it_.stops.flatMap((s) => [s.arrive, s.depart]);
    const sorted = [...times].sort();
    expect(times).toEqual(sorted);
  });
});

describe("buildTimedItinerary — packed pacing, origin near c", () => {
  const it_ = buildTimedItinerary(fixture(), {
    startTime: "10:30",
    pacing: "packed",
    origin: { lat: 35.0025, lng: 135.0 },
  });

  it("orders c,b,a with Python times (start 10:30, dwell 5 each)", () => {
    expect(it_.stops.map((s) => [s.cluster_id, s.arrive, s.depart, s.dwell_minutes])).toEqual([
      ["c", "10:30", "10:35", 5],
      ["b", "10:36", "10:41", 5],
      ["a", "10:42", "10:47", 5],
    ]);
  });

  it("matches Python legs + totals for packed pacing", () => {
    expect(it_.legs.map((l) => [l.from_id, l.to_id, l.duration_minutes, l.distance_m])).toEqual([
      ["c", "b", 1, 111.2],
      ["b", "a", 1, 111.2],
    ]);
    expect(it_.total_minutes).toBe(17);
    expect(it_.total_distance_m).toBe(222.4);
    expect(it_.pacing).toBe("packed");
  });
});

describe("buildTimedItinerary — distant legs ride transit", () => {
  // Uji Bridge (34.8892, 135.8067) to Kyoto Station (34.9858, 135.7588) is
  // about 12 km — nobody walks it, so the leg must ride transit with its own
  // minutes, never a multi-hour walk.
  const crossCity = (): LocationCluster<RawPoint>[] => [
    mk("uji", 34.8892, 2, "Uji Bridge", 135.8067),
    mk("kyoto", 34.9858, 2, "Kyoto Station", 135.7588),
  ];

  it("marks a cross-city hop as transit, never a walk", () => {
    const r = buildTimedItinerary(crossCity(), { pacing: "normal" });
    expect(r.legs).toHaveLength(1);
    const leg = r.legs.at(0);
    expect(leg?.mode).toBe("transit");
    expect(leg?.duration_minutes).toBeGreaterThan(0);
    expect(leg?.distance_m).toBeGreaterThan(10_000);
  });

  it("keeps short hops walking when one route mixes both kinds of leg", () => {
    const mixed = (): LocationCluster<RawPoint>[] => [
      mk("uji", 34.8892, 2, "Uji Bridge", 135.8067),
      mk("kyoto", 34.9858, 2, "Kyoto Station", 135.7588),
      mk("near", 34.9866, 2, "Shichijo", 135.7588),
    ];
    const r = buildTimedItinerary(mixed(), { pacing: "normal" });
    expect(r.legs.map((leg) => leg.mode)).toContain("transit");
    expect(r.legs.map((leg) => leg.mode)).toContain("walk");
  });
});

describe("buildTimedItinerary — walking detour coefficient", () => {
  const far = (): LocationCluster<RawPoint>[] => [
    mk("a", 35.0, 2, "Start"),
    mk("b", 35.01, 2, "End"),
  ];

  it("pins x1.3 walking duration while keeping distance raw for each pacing", () => {
    const cases = [
      ["chill", 22, 46],
      ["normal", 18, 34],
      ["packed", 14, 24],
    ] as const;
    const actual = cases.map(([pacing]) => {
      const r = buildTimedItinerary(far(), { pacing });
      return [pacing, r.legs.at(0)?.duration_minutes, r.legs.at(0)?.distance_m, r.total_minutes];
    });
    expect(actual).toEqual([
      ["chill", 22, 1111.9, 46],
      ["normal", 18, 1111.9, 34],
      ["packed", 14, 1111.9, 24],
    ]);
  });
});

describe("buildTimedItinerary — edge cases (Python parity)", () => {
  it("returns an empty envelope for no clusters", () => {
    const r = buildTimedItinerary([], { pacing: "chill" });
    expect(r).toEqual({
      stops: [],
      legs: [],
      total_minutes: 0,
      total_distance_m: 0,
      pacing: "chill",
      start_time: "09:00",
    });
  });

  it("falls back to normal pacing for an unknown value", () => {
    expect(buildTimedItinerary(fixture(), { pacing: "zoom" }).pacing).toBe("normal");
    expect(buildTimedItinerary([], { pacing: "zoom" }).pacing).toBe("normal");
  });

  it("handles a single cluster: no legs, total_minutes == dwell", () => {
    const r = buildTimedItinerary([mk("a", 35.0, 2, "Solo")], { pacing: "normal" });
    expect(r.legs).toEqual([]);
    expect(r.total_minutes).toBe(8);
    expect(r.stops.at(0)?.depart).toBe("09:08");
    expect(r.total_distance_m).toBe(0);
  });

  it("throws when given more than 50 clusters", () => {
    const many = Array.from({ length: 51 }, (_, i) =>
      mk(`p${String(i).padStart(3, "0")}`, 35 + i * 0.001, 1, `P${String(i)}`),
    );
    expect(() => buildTimedItinerary(many)).toThrow(/max 50/);
  });
});
