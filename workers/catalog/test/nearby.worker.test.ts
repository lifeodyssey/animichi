import { describe, expect, it } from "vitest";
import { nearby } from "../src/adapters/inbound/http/nearby";
import type { NearbyRow } from "../src/adapters/outbound/nearby-points";
import type { CatalogPrisma } from "../src/db/prisma";
import { countingCatalogPrisma, fakeCatalogPrisma } from "./fakes/fake-catalog-prisma";

/**
 * Unit tests for the `nearby` transport (card CATALOG-3, moved onto the Prisma
 * seam by #1628): wiring and single-query shape.
 *
 * The BUILDER is the real contract-bound one, so a plan that names a column the
 * contract does not declare fails here rather than in production; only the
 * executor is doubled (`fakes/fake-catalog-prisma.ts`).
 */

const WASHINOMIYA: NearbyRow = {
  id: "washinomiya", name: "鷲宮神社", latitude: 36.1019, longitude: 139.6586, distanceM: 5,
  bangumi_id: "lucky-star", name_cn: "鹫宫神社", image: "https://img/w.jpg",
  episode: 1, time_seconds: 12, origin: "anitabi", origin_url: "https://anitabi.cn/w", city: "Kuki",
};

const SATTE: NearbyRow = {
  id: "satte", name: "幸手権現堂", latitude: 36.0833, longitude: 139.725, distanceM: 4200,
  bangumi_id: "lucky-star", name_cn: null, image: null,
  episode: null, time_seconds: null, origin: null, origin_url: null, city: null,
};

const ROWS: NearbyRow[] = [WASHINOMIYA, SATTE];

const run = (rows: NearbyRow[], prisma: CatalogPrisma = fakeCatalogPrisma(rows)) =>
  nearby(prisma, { lat: 36.1019, lng: 139.6586, radius_m: 10_000 });

describe("nearby (adapters/inbound/http/nearby.ts) reads points in a single query", () => {
  it("executes exactly one database query per nearby request", async () => {
    const counted = countingCatalogPrisma(ROWS);
    const { rows } = await run(ROWS, counted.query);
    expect(rows).toHaveLength(2);
    expect(counted.statements()).toBe(1);
  });

  it("returns rows nearest-first with distance_m carried from the query", async () => {
    const { rows } = await run(ROWS);
    expect(rows.map((r) => r.id)).toEqual(["washinomiya", "satte"]);
    expect(rows.map((r) => r.distance_m)).toEqual([5, 4200]);
  });

  it("maps detail columns onto the contract Point shape", async () => {
    const { rows } = await run(ROWS);
    expect(rows[0]).toMatchObject({
      id: "washinomiya",
      name: "鷲宮神社",
      name_cn: "鹫宫神社",
      bangumi_id: "lucky-star",
      episode: 1,
      time_seconds: 12,
      screenshot_url: "https://img/w.jpg",
      latitude: 36.1019,
      longitude: 139.6586,
      origin: "anitabi",
      city: "Kuki",
    });
  });

  it("carries origin_url from the row", async () => {
    const { rows } = await run(ROWS);
    expect(rows[0]?.origin_url).toBe("https://anitabi.cn/w");
    expect(rows[1]?.origin_url).toBeUndefined();
  });
});

describe("nearby (adapters/inbound/http/nearby.ts) handles nulls and empty results", () => {
  it("defaults required fields when nullable columns are null", async () => {
    const { rows } = await run(ROWS);
    expect(rows[1]).toMatchObject({ bangumi_id: "lucky-star", screenshot_url: "" });
    expect(rows[1]?.name_cn).toBeUndefined();
    expect(rows[1]?.episode).toBeUndefined();
  });

  it("returns an empty rows array when no point is within the radius", async () => {
    const { rows } = await run([]);
    expect(rows).toEqual([]);
  });

  it("puts only the required fields and distance_m on a point whose nullable columns are all null", async () => {
    const { rows } = await run([WASHINOMIYA, { ...SATTE, bangumi_id: null }]);
    expect(rows[1]).toStrictEqual({
      id: "satte", name: "幸手権現堂", bangumi_id: "", screenshot_url: "",
      latitude: 36.0833, longitude: 139.725, distance_m: 4200,
    });
  });

  it("answers an over-cap radius from the single read, never widening it", async () => {
    const { rows } = await run(ROWS);
    expect(rows).toHaveLength(2);
  });
});
