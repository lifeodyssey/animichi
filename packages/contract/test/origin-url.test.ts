import { describe, expect, it } from "vitest";
import { isHttpUrl, parseHttpUrl } from "../src/anitabi-display.ts";
import { AnimeScene, Point } from "../src/models.ts";

const SAFE_URLS = [
  "https://www.b-ch.com/ttl/index.php?ttl_c=1",
  "http://example.com/scene",
  "HTTPS://ANITABI.CN/map",
];

const UNSAFE_URLS = [
  "javascript:alert(1)",
  "JAVASCRIPT:alert(1)",
  "data:text/html,<script>alert(1)</script>",
  "vbscript:msgbox(1)",
  "file:///etc/passwd",
  "//evil.example/path",
  "not a url",
  "",
];

const BASE_POINT = {
  id: "p1",
  name: "Uji Bridge",
  screenshot_url: "https://cdn.test/uji.jpg",
  latitude: 34.8915,
  longitude: 135.8078,
  bangumi_id: "10380",
};

const BASE_SCENE = {
  id: "p1",
  name: "Uji Bridge",
  screenshot_url: "https://cdn.test/uji.jpg",
  shot_count: 3,
  lat: 34.8915,
  lng: 135.8078,
};

describe("origin_url scheme validation", () => {
  it.each(SAFE_URLS)("accepts http(s) origin_url: %s", (url) => {
    expect(isHttpUrl(url)).toBe(true);
    expect(parseHttpUrl(url)).toBe(url);
    expect(Point.safeParse({ ...BASE_POINT, origin_url: url }).success).toBe(true);
    expect(AnimeScene.safeParse({ ...BASE_SCENE, origin_url: url }).success).toBe(true);
  });

  it.each(UNSAFE_URLS)("rejects non-http(s) or malformed origin_url: %s", (url) => {
    expect(isHttpUrl(url)).toBe(false);
    expect(parseHttpUrl(url)).toBeNull();
    expect(Point.safeParse({ ...BASE_POINT, origin_url: url }).success).toBe(false);
    expect(AnimeScene.safeParse({ ...BASE_SCENE, origin_url: url }).success).toBe(false);
  });

  it("trims surrounding whitespace and rejects null or undefined", () => {
    expect(parseHttpUrl("  https://anitabi.cn/map  ")).toBe("https://anitabi.cn/map");
    expect(parseHttpUrl(null)).toBeNull();
    expect(parseHttpUrl(undefined)).toBeNull();
  });
});
