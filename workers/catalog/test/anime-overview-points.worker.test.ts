import { describe, expect, it } from "vitest";
import { getBangumiOverview } from "../src/application/get-bangumi-overview";
import { overviewPointsDb } from "../src/adapters/outbound/overview-points";
import { fakeCatalogPrisma } from "./fakes/fake-catalog-prisma";

/**
 * Unit tests for the Point-directory projection of `getBangumiOverview`:
 * scene-order sorting, determinism, the directory cap and URL sanitization.
 * Split out of `anime-overview.worker.test.ts` so both files stay inside the
 * 200-line test-file ceiling.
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
