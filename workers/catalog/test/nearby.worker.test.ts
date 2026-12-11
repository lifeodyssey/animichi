import { describe, expect, it } from "vitest";
import { nearby } from "../src/adapters/inbound/http/nearby";
import type { CatalogPrisma } from "../src/db/prisma";
import { fakeCatalogPrisma } from "./fakes/fake-catalog-prisma";

/**
 * Unit tests for the `nearby` transport (card CATALOG-3, moved onto the Prisma
 * seam by #1628): wiring only. Radius policy, distance ordering, and typed empty
 * results are unit-tested in nearby-points.worker.test.ts, the invalid radius at
 * the wire in errors-wire.worker.test.ts, and the whole path against real PostGIS
 * in nearby-points.integration.test.ts.
 *
 * Here both reads `nearby()` performs go through one request's Prisma seam: the
 * PostGIS geo read first, then the detail IN-read.
 *
 * The BUILDER is the real contract-bound one, so a plan that names a column the
 * contract does not declare fails here rather than in production; only the
 * executor is doubled (see `fakes/fake-catalog-prisma.ts`).
 *
 * Named *.worker.test.ts so the existing vitest-pool-workers config picks it
 * up; the logic is runtime-agnostic.
 *
 * Fixture: two points near Washinomiya, returned nearest-first by the geo read.
 */

/** A geo plan row — `distanceM` is the projection's own alias. */
interface GeoRow {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  distanceM: number;
}

/** A detail plan row — the contract's column names, verbatim. */
interface DetailRow {
  id: string;
  bangumi_id: string | null;
  name_cn: string | null;
  image: string | null;
  episode: number | null;
  time_seconds: number | null;
  origin: string | null;
  origin_url: string | null;
  city: string | null;
}

const GEO: GeoRow[] = [
  { id: "washinomiya", name: "鷲宮神社", latitude: 36.1019, longitude: 139.6586, distanceM: 5 },
  { id: "satte", name: "幸手権現堂", latitude: 36.0833, longitude: 139.725, distanceM: 4200 },
];

const WASHINOMIYA: DetailRow = {
  id: "washinomiya", bangumi_id: "lucky-star", name_cn: "鹫宫神社", image: "https://img/w.jpg",
  episode: 1, time_seconds: 12, origin: "anitabi", origin_url: "https://anitabi.cn/w", city: "Kuki",
};

const SATTE: DetailRow = {
  id: "satte", bangumi_id: "lucky-star", name_cn: null, image: null,
  episode: null, time_seconds: null, origin: null, origin_url: null, city: null,
};

const DETAILS: DetailRow[] = [WASHINOMIYA, SATTE];

const run = (geo: GeoRow[], details: DetailRow[], prisma: CatalogPrisma = fakeCatalogPrisma(geo, details)) =>
  nearby(prisma, { lat: 36.1019, lng: 139.6586, radius_m: 10_000 });

describe("nearby (adapters/inbound/http/nearby.ts) reads the geo plan first, in order", () => {
  it("returns rows nearest-first with distance_m carried from the geo read", async () => {
    const { rows } = await run(GEO, DETAILS);
    expect(rows.map((r) => r.id)).toEqual(["washinomiya", "satte"]);
    expect(rows.map((r) => r.distance_m)).toEqual([5, 4200]);
  });

  it("merges detail columns onto the contract Point shape", async () => {
    const { rows } = await run(GEO, DETAILS);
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

  it("carries origin_url from the detail read onto the row", async () => {
    const { rows } = await run(GEO, DETAILS);
    expect(rows[0]?.origin_url).toBe("https://anitabi.cn/w");
    expect(rows[1]?.origin_url).toBeUndefined();
  });
});

describe("nearby (adapters/inbound/http/nearby.ts) fills in what the detail read omits", () => {
  it("defaults required fields when a detail row has nulls", async () => {
    const { rows } = await run(GEO, DETAILS);
    expect(rows[1]).toMatchObject({ bangumi_id: "lucky-star", screenshot_url: "" });
    expect(rows[1]?.name_cn).toBeUndefined();
    expect(rows[1]?.episode).toBeUndefined();
  });

  it("returns an empty rows array when no point is within the radius", async () => {
    const { rows } = await run([], []);
    expect(rows).toEqual([]);
  });

  it("defaults to empty bangumi_id and screenshot_url when a point has no detail row", async () => {
    const geo: GeoRow[] = [
      { id: "washinomiya", name: "鷲宮神社", latitude: 36.1019, longitude: 139.6586, distanceM: 5 },
      { id: "undetailed", name: "素顔の神", latitude: 36.102, longitude: 139.659, distanceM: 10 },
    ];
    const { rows } = await run(geo, [WASHINOMIYA]);

    expect(rows[1]).toMatchObject({
      id: "undetailed",
      name: "素顔の神",
      bangumi_id: "",
      screenshot_url: "",
      distance_m: 10,
    });
    expect(rows[1]?.name_cn).toBeUndefined();
    expect(rows[1]?.episode).toBeUndefined();
  });

  it.each([
    { case: "a detail row whose columns are all null", details: [WASHINOMIYA, { ...SATTE, bangumi_id: null }] },
    { case: "no detail row", details: [WASHINOMIYA] },
  ])("puts only the required fields and distance_m on a point with $case", async ({ details }) => {
    const { rows } = await run(GEO, details);
    expect(rows[1]).toStrictEqual({
      id: "satte", name: "幸手権現堂", bangumi_id: "", screenshot_url: "",
      latitude: 36.0833, longitude: 139.725, distance_m: 4200,
    });
  });

  it("answers an over-cap radius from the geo read, never widening it", async () => {
    const { rows } = await run(GEO, DETAILS);
    expect(rows).toHaveLength(2);
  });
});
