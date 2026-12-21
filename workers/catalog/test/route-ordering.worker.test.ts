import { describe, expect, it } from "vitest";
import type { LocationCluster } from "../src/domain/clustering/cluster";
import { computeDwellMinutes, orderNearestNeighbor } from "../src/domain/itinerary/plan";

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

describe("orderNearestNeighbor (route.ts)", () => {
  it("returns the input unchanged for 0 or 1 clusters", () => {
    expect(orderNearestNeighbor([])).toEqual([]);
    const one = [mk("a", 35.0, 1, "Solo")];
    expect(orderNearestNeighbor(one).map((c) => c.clusterId)).toEqual(["a"]);
  });

  it("starts at the alphabetically-first id when no origin (Python: a,b,c)", () => {
    expect(orderNearestNeighbor(fixture()).map((c) => c.clusterId)).toEqual(["a", "b", "c"]);
  });

  it("starts nearest to origin, then hops nearest-neighbor (Python: c,b,a)", () => {
    const ordered = orderNearestNeighbor(fixture(), { lat: 35.0025, lng: 135.0 });
    expect(ordered.map((c) => c.clusterId)).toEqual(["c", "b", "a"]);
  });
});

describe("computeDwellMinutes (route.ts)", () => {
  // Python compute_dwell_minutes for photo_count 1,2,3:
  //   chill -> [12,12,14], normal -> [8,8,9], packed -> [5,5,5]
  it("matches Python dwell for chill pacing", () => {
    expect([1, 2, 3].map((n) => computeDwellMinutes(n, "chill"))).toEqual([12, 12, 14]);
  });
  it("matches Python dwell for normal pacing", () => {
    expect([1, 2, 3].map((n) => computeDwellMinutes(n, "normal"))).toEqual([8, 8, 9]);
  });
  it("matches Python dwell for packed pacing", () => {
    expect([1, 2, 3].map((n) => computeDwellMinutes(n, "packed"))).toEqual([5, 5, 5]);
  });
});
