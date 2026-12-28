import test from "node:test";
import assert from "node:assert/strict";
import { localizedCityName, looksLikeWrongVariant, normalizeTitle, proxiedScreenshotUrl, proxyScreenshots } from "@animichi/agent";
import type { Point } from "@animichi/contract";

void test("a known city uses the requested language", () => {
  assert.equal(localizedCityName("Uji", "ja"), "宇治");
  assert.equal(localizedCityName("Uji", "zh"), "宇治");
});

void test("unknown cities, locales and inherited object names use the supplied city", () => {
  assert.equal(localizedCityName("Uji", "en"), "Uji");
  assert.equal(localizedCityName("Unknown town", "ja"), "Unknown town");
  assert.equal(localizedCityName("toString", "ja"), "toString");
  assert.equal(localizedCityName("Uji", "toString"), "Uji");
});

for (const source of [
  "http://image.anitabi.cn/a.jpg", "https://image.anitabi.cn/a.jpg?plan=h360#scene",
  "http://image.anitabi.cn:80/a", "https://image.anitabi.cn:443/b",
  "screenshot/a.jpg", "/2024/a.jpg", "/img/screenshot/a.jpg", "/img/points/p_1-9",
]) {
  void test(`a screenshot from ${source} names the point without a plan`, () => {
    assert.equal(proxiedScreenshotUrl(source, "p_1-9"), "/img/points/p_1-9");
  });
}

for (const source of [
  "", "https://example.com/a.jpg", "https://image.anitabi.cn.example/a.jpg", "https://user@image.anitabi.cn/a.jpg",
  "https://image.anitabi.cnscreenshot/a.jpg", "http://image.anitabi.cn:443/a",
  "https://image.anitabi.cn:9000/a.jpg", "https://image.anitabi.cn/", "//image.anitabi.cn/a.jpg",
  "javascript:alert(1)", "screenshot/../a", "/a%252Fb", "/img/../a", "/a\\b", "screenshot//a",
]) {
  void test(`invalid screenshot ${source} cannot become a public photo`, () => {
    assert.equal(proxiedScreenshotUrl(source, "1"), "");
  });
}

for (const id of ["", "..", "a/b", "a%2Fb", "x?plan=h160", "a".repeat(129)]) {
  void test(`unrouteable point ID ${id} cannot produce a public URL`, () => {
    assert.equal(proxiedScreenshotUrl("screenshot/a.jpg", id), "");
  });
}

void test("rewriting screenshots keeps public Point data and leaves input rows untouched", () => {
  const point: Point = { id: "1", bangumi_id: "2", name: "橋", latitude: 34.89, longitude: 135.80, screenshot_url: "screenshot/bridge.jpg" };
  const empty = { ...point, id: "3", screenshot_url: "" };
  assert.deepEqual(proxyScreenshots([point, empty]), [{ ...point, screenshot_url: "/img/points/1" }, empty]);
  assert.equal(point.screenshot_url, "screenshot/bridge.jpg");
});

void test("title matching folds width and punctuation and accepts an exact alias", () => {
  assert.equal(normalizeTitle(" ＨＡＲＵＨＩ ☆ ２ "), "haruhi2");
  assert.equal(looksLikeWrongVariant("Haruhi 2", ["Haruhi", "ＨＡＲＵＨＩ ２"]), false);
});

void test("a parent title or divergent season cannot stand in for the requested work", () => {
  assert.equal(looksLikeWrongVariant("Haruhi season two", ["Haruhi"]), true);
  assert.equal(looksLikeWrongVariant("Haruhi first", ["Haruhi second"]), true);
  assert.equal(looksLikeWrongVariant("Haruhi", [undefined, "", "Lucky Star"]), false);
  assert.equal(looksLikeWrongVariant("Haruhi", []), false);
});
