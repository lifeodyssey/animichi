import { describe, expect, it } from "vitest";
import {
  buildMockItinerary,
  findAnimeOverview,
  findPoint,
  mockAnimeOverviews,
  mockPoints,
  mockPopular,
  mockSavedRouteTitle,
  mockSavedRoutes,
} from "../../../src/mocks/data";

describe("offline mock data", () => {
  it("ships realistic pilgrimage points for four anime", () => {
    expect(mockPoints.length).toBeGreaterThanOrEqual(10);
    expect(Object.keys(mockAnimeOverviews)).toEqual(["1001", "1002", "1003", "12345"]);
    for (const point of mockPoints) {
      expect(point.screenshot_url.startsWith("/images/")).toBe(true);
      expect(Math.abs(point.latitude)).toBeLessThanOrEqual(90);
      expect(Math.abs(point.longitude)).toBeLessThanOrEqual(180);
    }
    expect(mockPopular).toHaveLength(4);
    expect(mockSavedRoutes.map((route) => route.status)).toEqual(["saved", "draft", "completed"]);
  });

  it("looks up points and overviews by id", () => {
    expect(findPoint("uji-bridge")?.name).toBe("宇治橋");
    expect(findPoint("missing")).toBeUndefined();
    expect(findAnimeOverview("1001")?.scenes).toHaveLength(2);
    expect(findAnimeOverview("missing")).toBeUndefined();
  });

  it("builds contract-shaped itineraries for known and unknown ids", () => {
    const full = buildMockItinerary(["uji-keihan", "uji-bridge", "uji-shrine", "uji-daikichiyama"]);
    expect(full.ordered_points).toHaveLength(4);
    expect(full.timed_itinerary.stops).toHaveLength(4);
    expect(full.timed_itinerary.legs).toHaveLength(3);
    expect(full.anime_title).toBe("響け！ユーフォニアム");
    expect(full.timed_itinerary.total_minutes).toBe(125);
    expect(buildMockItinerary(["hida-station"]).cover_url).toBe("/images/landing/route-suga.webp");
    const empty = buildMockItinerary(["missing"]);
    expect(empty.point_count).toBe(0);
    expect(empty.timed_itinerary.total_minutes).toBe(0);
    expect(empty.cover_url).toBeUndefined();
  });

  it("derives a saved-route title from the first known city", () => {
    expect(mockSavedRouteTitle(["tokyo-suga"])).toContain("東京");
    expect(mockSavedRouteTitle(["missing"])).toBe("オフライン巡礼ルート");
  });
});
