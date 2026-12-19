import { describe, expect, it } from "vitest";
import { Point, AnimeScene } from "@animichi/contract/models";
import { toPoint } from "../src/application/point-row";
import { getBangumiOverview } from "../src/application/get-bangumi-overview";
import { overviewPointsDb } from "../src/adapters/outbound/overview-points";
import { SNAPSHOT_ROWS } from "../src/import/snapshot-rows";
import { fakeCatalogPrisma } from "./fakes/fake-catalog-prisma";

const BASE_POINT_ROW = {
  id: "spot-1",
  name: "Uji Bridge",
  name_cn: null,
  bangumi_id: "1",
  episode: 1,
  time_seconds: 10,
  image: "https://image.anitabi.cn/p1.jpg",
  latitude: 34.8923,
  longitude: 135.8065,
  city: "Uji",
  origin: "Anitabi",
  origin_url: "https://example.com/source",
};

const INVALID_URLS: readonly (readonly [label: string, url: string])[] = [
  ["javascript:", "javascript:alert(1)"],
  ["data:", "data:text/html,<h1>x</h1>"],
  ["ftp:", "ftp://example.com/a"],
  ["malformed", "not-a-url"],
  ["empty", ""],
];

describe("toPoint legacy origin_url sanitization", () => {
  for (const [label, invalidUrl] of INVALID_URLS) {
    it(`drops invalid legacy origin_url (${label}) while keeping the point valid`, () => {
      const point = toPoint({ ...BASE_POINT_ROW, origin_url: invalidUrl });
      expect(point.origin).toBe("Anitabi");
      expect(point.origin_url).toBeUndefined();
      expect(Point.safeParse(point).success).toBe(true);
    });
  }

  it("preserves valid http/https origin_url", () => {
    const point = toPoint(BASE_POINT_ROW);
    expect(point.origin_url).toBe("https://example.com/source");
    expect(Point.safeParse(point).success).toBe(true);
  });
});

describe("getBangumiOverview legacy scene origin_url sanitization", () => {
  for (const [label, invalidUrl] of INVALID_URLS) {
    it(`drops invalid legacy scene origin_url (${label}) while keeping the scene valid`, async () => {
      const rows = [{
        id: "k1", name: "K1", image: "https://img/k1.jpg",
        latitude: 35.3066, longitude: 139.4889, city: "Kamakura",
        origin: "Anitabi", origin_url: invalidUrl,
      }];
      const overview = await getBangumiOverview(overviewPointsDb(fakeCatalogPrisma(rows)), { bangumi_id: "100" });
      expect(overview.scenes[0]?.origin).toBe("Anitabi");
      expect(overview.scenes[0]?.origin_url).toBeUndefined();
      expect(AnimeScene.safeParse(overview.scenes[0]).success).toBe(true);
    });
  }
});

describe("SNAPSHOT_ROWS.points legacy originUrl sanitization", () => {
  it("nulls invalid legacy originUrl and preserves valid https originUrl", () => {
    const imported = SNAPSHOT_ROWS.points([
      {
        id: "p-bad", bangumiId: "1", name: "Bad", nameCn: null,
        latitude: 35.0, longitude: 139.0, image: null, episode: null,
        timeSeconds: 0, sceneDesc: null, origin: "Anitabi",
        originUrl: "javascript:alert(1)", city: "Tokyo",
      },
      {
        id: "p-good", bangumiId: "1", name: "Good", nameCn: null,
        latitude: 35.0, longitude: 139.0, image: null, episode: null,
        timeSeconds: 0, sceneDesc: null, origin: "Anitabi",
        originUrl: "https://example.com/ok", city: "Tokyo",
      },
    ]);
    expect(imported[0]).toMatchObject({ id: "p-bad", origin: "Anitabi", origin_url: null });
    expect(imported[1]).toMatchObject({ id: "p-good", origin: "Anitabi", origin_url: "https://example.com/ok" });
  });
});
