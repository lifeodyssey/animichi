import { describe, expect, it } from "vitest";
import { AnimeOverviewNotFoundError, getBangumiOverview } from "../src/application/get-bangumi-overview";
import { overviewPointsDb } from "../src/adapters/outbound/overview-points";
import { fakeCatalogPrisma } from "./fakes/fake-catalog-prisma";

/**
 * Unit tests for the public `animeOverview` read: the `getBangumiOverview` use
 * case over the `overviewPointsDb` adapter. No Docker / no live Postgres: the
 * adapter only calls the seam's `executor.query(plan)`, so a typed fake is
 * injected. Asserts the contract AnimeOverview shape: bubble aggregation
 * (region + count), 名場面 ranking (by shot count), and per-region sample routes.
 * Named *.worker.test.ts so vitest-pool-workers picks it up.
 */

interface FixtureRow {
  id: string;
  name: string;
  image: string | null;
  latitude: number;
  longitude: number;
  city: string | null;
  origin?: string | null;
  origin_url?: string | null;
  episode: number | null;
  time_seconds: number | null;
}

function row(id: string, lat: number, lng: number, city: string | null, image: string | null = null): FixtureRow {
  return { id, name: id.toUpperCase(), image, latitude: lat, longitude: lng, city, episode: null, time_seconds: null };
}

/** A known work with no points: the points read answers empty, the probe finds it. */
function knownEmptyReader(): ReturnType<typeof fakeCatalogPrisma> {
  return fakeCatalogPrisma([], [{ id: "999" }]);
}

// Two Kamakura points co-located (< 50m → one cluster of 2 shots) + one lone Hakone point.
const KAMAKURA_A = row("k1", 35.30660, 139.48890, "Kamakura", "https://img/k1.jpg");
const KAMAKURA_B = row("k2", 35.30661, 139.48891, "Kamakura");
const HAKONE = row("h1", 35.23230, 139.10690, "Hakone", "https://img/h1.jpg");
const SPREAD: FixtureRow[] = [KAMAKURA_A, KAMAKURA_B, HAKONE];

describe("getBangumiOverview (application/get-bangumi-overview.ts)", () => {
  it("aggregates region bubbles with counts and centroids", async () => {
    const result = await getBangumiOverview(overviewPointsDb(fakeCatalogPrisma(SPREAD)), { bangumi_id: "100" });
    expect(result.bangumi_id).toBe("100");
    expect(result.points_length).toBe(3);
    expect(result.circles.map((c) => [c.region, c.count])).toEqual([
      ["Kamakura", 2],
      ["Hakone", 1],
    ]);
    const [kamakura] = result.circles;
    expect(kamakura?.lat).toBeCloseTo(35.306605, 6);
    expect(kamakura?.lng).toBeCloseTo(139.488905, 6);
  });

  it("ranks 名場面 by shot count (co-located points merge into one scene)", async () => {
    const result = await getBangumiOverview(overviewPointsDb(fakeCatalogPrisma(SPREAD)), { bangumi_id: "100" });
    expect(result.scenes.map((s) => [s.id, s.shot_count])).toEqual([
      ["k1", 2],
      ["h1", 1],
    ]);
    const [top] = result.scenes;
    expect(top).toMatchObject({ name: "K1", screenshot_url: "https://img/k1.jpg", city: "Kamakura" });
  });

  it("carries the representative point's origin onto the scene", async () => {
    const rows = [
      { ...KAMAKURA_A, origin: "バンダイチャンネル", origin_url: "https://www.b-ch.com/ttl/index.php?ttl_c=1" },
      KAMAKURA_B,
    ];
    const result = await getBangumiOverview(overviewPointsDb(fakeCatalogPrisma(rows)), { bangumi_id: "100" });
    expect(result.scenes[0]).toMatchObject({
      origin: "バンダイチャンネル",
      origin_url: "https://www.b-ch.com/ttl/index.php?ttl_c=1",
    });
  });

  it("omits non-http origin_url values from legacy rows while keeping origin", async () => {
    const rows = [{ ...KAMAKURA_A, origin: "Legacy", origin_url: "javascript:void(0)" }];
    const result = await getBangumiOverview(overviewPointsDb(fakeCatalogPrisma(rows)), { bangumi_id: "100" });
    expect(result.scenes[0]?.origin).toBe("Legacy");
    expect(result.scenes[0]?.origin_url).toBeUndefined();
  });

  it("suggests per-region sample routes ordered by spot count", async () => {
    const result = await getBangumiOverview(overviewPointsDb(fakeCatalogPrisma(SPREAD)), { bangumi_id: "100" });
    expect(result.sample_itineraries).toEqual([
      { region: "Kamakura", point_ids: ["k1", "k2"] },
      { region: "Hakone", point_ids: ["h1"] },
    ]);
  });

});

describe("getBangumiOverview empty and missing work behavior", () => {
  it("returns an empty-but-valid overview when a known work has no points", async () => {
    const result = await getBangumiOverview(overviewPointsDb(knownEmptyReader()), { bangumi_id: "999" });
    expect(result).toEqual({
      bangumi_id: "999",
      points_length: 0,
      circles: [],
      scenes: [],
      sample_itineraries: [],
      points: [],
    });
  });

  it("throws a typed domain miss when the anime does not exist", async () => {
    await expect(getBangumiOverview(overviewPointsDb(fakeCatalogPrisma([])), { bangumi_id: "404" }))
      .rejects.toBeInstanceOf(AnimeOverviewNotFoundError);
  });

});

describe("getBangumiOverview scene edge cases", () => {
  it("returns empty circles (no region clustering) for spots lacking a city, without erroring", async () => {
    const noCity: FixtureRow[] = [row("n1", 35.0, 139.0, null), row("n2", 36.0, 140.0, "")];
    const result = await getBangumiOverview(overviewPointsDb(fakeCatalogPrisma(noCity)), { bangumi_id: "200" });
    expect(result.circles).toEqual([]);
    expect(result.sample_itineraries).toEqual([]);
    expect(result.scenes).toHaveLength(2);
    expect(result.points_length).toBe(2);
  });

  it("omits city on a scene whose representative point has no city", async () => {
    const result = await getBangumiOverview(overviewPointsDb(fakeCatalogPrisma([row("x1", 34.0, 138.0, null)])), { bangumi_id: "300" });
    expect(result.scenes[0]?.city).toBeUndefined();
    expect(result.scenes[0]?.screenshot_url).toBeNull();
  });

  it("uses an image-bearing cluster member as the representative", async () => {
    const rows = [
      row("a-no-image", 35.0, 139.0, "Tokyo"),
      row("b-image", 35.00001, 139.00001, "Tokyo", "https://img/scene.jpg"),
    ];
    const result = await getBangumiOverview(overviewPointsDb(fakeCatalogPrisma(rows)), { bangumi_id: "301" });
    expect(result.scenes[0]).toMatchObject({
      id: "b-image", screenshot_url: "https://img/scene.jpg", shot_count: 2,
    });
  });

  it("includes a large co-located cluster at the tail of the ID range", async () => {
    const prefix = Array.from({ length: 520 }, (_, index) =>
      row(`p-${String(index).padStart(3, "0")}`, 30 + index * 0.001, 138.0, "Tokyo"));
    const tail = Array.from({ length: 100 }, (_, index) =>
      row(`z-${String(index).padStart(3, "0")}`, 35.0, 139.0, "Tokyo"));
    const rows = [...prefix, ...tail];
    const result = await getBangumiOverview(overviewPointsDb(fakeCatalogPrisma(rows)), { bangumi_id: "302" });
    expect(result.points_length).toBe(620);
    expect(result.scenes[0]).toMatchObject({ id: "z-000", shot_count: 100 });
  });
});

describe("getBangumiOverview output caps", () => {
  it("caps scenes at 20, sample routes at 3 regions, and point ids at 12 per route", async () => {
    const result = await getBangumiOverview(overviewPointsDb(fakeCatalogPrisma(cappedFixture())), { bangumi_id: "400" });
    expect(result.scenes).toHaveLength(20);
    expect(result.sample_itineraries.map((r) => r.region)).toEqual(["A", "B", "C"]);
    expect(result.sample_itineraries[0]?.point_ids).toHaveLength(12);
  });
});

/** 21 far-apart points across 4 regions (A:15, B:3, C:2, D:1) — exercises the
 * scene (20), region (3), and per-route point (12) caps in one fixture. */
function cappedFixture(): FixtureRow[] {
  const plan: [string, number][] = [["A", 15], ["B", 3], ["C", 2], ["D", 1]];
  let seq = 0;
  return plan.flatMap(([region, n]) =>
    Array.from({ length: n }, () => {
      const id = `${region}-${String(seq).padStart(2, "0")}`;
      return row(id, 30 + seq++ * 0.01, 138.0, region);
    }),
  );
}

describe("getBangumiOverview tie-breaks and representatives", () => {
  it("orders equal-count circles by region name", async () => {
    const rows = [
      row("c1", 35.0, 139.0, "Zed"),
      row("c2", 36.0, 140.0, "Alpha"),
    ];
    const result = await getBangumiOverview(overviewPointsDb(fakeCatalogPrisma(rows)), { bangumi_id: "400" });
    expect(result.circles.map((circle) => circle.region)).toEqual(["Alpha", "Zed"]);
  });

  it("uses a member without an image as representative, keeping screenshot null", async () => {
    const rows = [
      row("b-first", 35.0, 139.0, "Tokyo", null),
      row("a-second", 35.00001, 139.00001, "Tokyo", null),
    ];
    const result = await getBangumiOverview(overviewPointsDb(fakeCatalogPrisma(rows)), { bangumi_id: "401" });
    expect(result.scenes[0]).toMatchObject({ screenshot_url: null, shot_count: 2 });
  });
});


describe("getBangumiOverview Point directory projection", () => {
  function fixtureWithSceneMeta(id: string, episode: number | null, time: number | null): FixtureRow {
    return { ...row(id, 35.0, 139.0, "Kyoto"), episode, time_seconds: time };
  }

  it("projects one directory row per published point in scene order", async () => {
    const rows = [
      fixtureWithSceneMeta("p-b", 2, 0),
      fixtureWithSceneMeta("p-a", 1, 90),
      fixtureWithSceneMeta("p-c", 1, 30),
    ];
    const result = await getBangumiOverview(overviewPointsDb(fakeCatalogPrisma(rows)), { bangumi_id: "400" });
    expect(result.points.map((point) => point.id)).toEqual(["p-c", "p-a", "p-b"]);
    expect(result.points[0]).toMatchObject({ name: "P-C", episode: 1, time_seconds: 30, city: "Kyoto" });
  });

  it("sorts rows without an episode after rows that carry one, ids breaking ties", async () => {
    const rows = [
      fixtureWithSceneMeta("z-no-episode", null, null),
      fixtureWithSceneMeta("a-first", 1, 0),
    ];
    const result = await getBangumiOverview(overviewPointsDb(fakeCatalogPrisma(rows)), { bangumi_id: "401" });
    expect(result.points.map((point) => point.id)).toEqual(["a-first", "z-no-episode"]);
  });

  it("is deterministic for the same row set regardless of input order", async () => {
    const rows = ["r1", "r2", "r3"].map((id, index) => fixtureWithSceneMeta(id, 1, (index + 1) * 10));
    const first = await getBangumiOverview(overviewPointsDb(fakeCatalogPrisma(rows)), { bangumi_id: "402" });
    const second = await getBangumiOverview(overviewPointsDb(fakeCatalogPrisma([...rows].reverse())), { bangumi_id: "402" });
    expect(first.points.map((point) => point.id)).toEqual(second.points.map((point) => point.id));
  });

  it("caps the directory at MAX_DIRECTORY_POINTS while points_length stays exact", async () => {
    const rows = Array.from({ length: 520 }, (_, index) => fixtureWithSceneMeta(`cap-${String(index).padStart(3, "0")}`, 1, index));
    const result = await getBangumiOverview(overviewPointsDb(fakeCatalogPrisma(rows)), { bangumi_id: "403" });
    expect(result.points_length).toBe(520);
    expect(result.points).toHaveLength(500);
    expect(result.points[0]?.id).toBe("cap-000");
    expect(result.points[499]?.id).toBe("cap-499");
  });

  it("sanitizes non-http origin_url on directory rows and keeps null screenshots nullable", async () => {
    const rows = [{ ...fixtureWithSceneMeta("s1", 1, 0), origin: "Legacy", origin_url: "javascript:void(0)" }];
    const result = await getBangumiOverview(overviewPointsDb(fakeCatalogPrisma(rows)), { bangumi_id: "404x" });
    expect(result.points[0]?.origin).toBe("Legacy");
    expect(result.points[0]?.origin_url).toBeUndefined();
    expect(result.points[0]?.screenshot_url).toBeNull();
  });
});
