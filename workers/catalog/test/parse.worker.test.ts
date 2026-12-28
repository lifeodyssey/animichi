import { describe, expect, it } from "vitest";
import { parseAnitabiPoints } from "../src/enrich/parse";

const BASE = {
  id: "al3yeri",
  name: "宇治橋",
  geo: [34.8915, 135.8078],
  image: "/2024/uji.jpg",
};

describe("parseAnitabiPoints origin mapping", () => {
  it("stores origin and originURL from the upstream payload", () => {
    const [row] = parseAnitabiPoints("10380", [{
      ...BASE,
      origin: "バンダイチャンネル",
      originURL: "https://www.b-ch.com/ttl/index.php?ttl_c=1",
    }]);
    expect(row?.origin).toBe("バンダイチャンネル");
    expect(row?.origin_url).toBe("https://www.b-ch.com/ttl/index.php?ttl_c=1");
  });

  it("reads origin_url when the payload uses the snake_case key", () => {
    const [row] = parseAnitabiPoints("10380", [{
      ...BASE,
      origin: "Anitabi",
      origin_url: "https://anitabi.cn/map",
    }]);
    expect(row?.origin_url).toBe("https://anitabi.cn/map");
  });

  it("stores null when the payload omits origin fields rather than inventing a value", () => {
    const [row] = parseAnitabiPoints("10380", [BASE]);
    expect(row?.origin).toBeNull();
    expect(row?.origin_url).toBeNull();
  });

  it("keeps valid http and case-insensitive https origin_url values", () => {
    const rows = parseAnitabiPoints("10380", [
      { ...BASE, id: "p-http", origin: "Src", originURL: "http://example.invalid/watch" },
      { ...BASE, id: "p-upper", origin: "Src", originURL: "HTTPS://EXAMPLE.INVALID/watch" },
    ]);
    expect(rows.map((row) => row.origin_url)).toEqual([
      "http://example.invalid/watch",
      "HTTPS://EXAMPLE.INVALID/watch",
    ]);
  });

  it("drops disallowed schemes and malformed origin_url values to null", () => {
    const rows = parseAnitabiPoints("10380", [
      { ...BASE, id: "probe-data", origin: "Src", originURL: "data:text/html,probe" },
      { ...BASE, id: "probe-js", origin: "Src", originURL: "javascript:void(0)" },
      { ...BASE, id: "probe-bad", origin: "Src", origin_url: "not a valid url" },
    ]);
    expect(rows.map((row) => row.origin_url)).toEqual([null, null, null]);
  });
});

describe("parseAnitabiPoints position handling", () => {
  const UNPLACED = [
    { id: "no-geo", name: "no position" },
    { id: "blank", name: "blank", geo: ["", ""] },
    { id: "north", name: "off the globe", geo: [91, 135.8] },
    { id: "east", name: "off the globe", geo: [34.8, 181] },
    { id: "zero-filled", name: "null island", geo: [0, 0] },
  ];

  it("skips every point that has no usable position, keeping the placed one", () => {
    const rows = parseAnitabiPoints("10380", [...UNPLACED, BASE]);
    expect(rows.map((row) => row.id)).toEqual([BASE.id]);
  });

  it("keeps a point whose latitude or longitude is 0", () => {
    const rows = parseAnitabiPoints("10380", [{ ...BASE, geo: [0, 135.8] }, { ...BASE, id: "p2", geo: [34.8, "0"] }]);
    expect(rows.map((row) => [row.latitude, row.longitude])).toEqual([[0, 135.8], [34.8, 0]]);
  });

  it("keeps both current and legacy coordinates in source order", () => {
    const answer = [...UNPLACED, BASE, { ...BASE, id: "legacy", geo: undefined, lat: "35.1", lng: 139.2 }];
    const ingested = parseAnitabiPoints("10380", answer).map((row) => [row.id, row.latitude, row.longitude]);
    expect(ingested).toEqual([[BASE.id, ...BASE.geo], ["legacy", 35.1, 139.2]]);
  });
});

describe("parseAnitabiPoints point identity", () => {
  it("trims ids and rejects duplicate normalized ids before coordinate/name filtering", () => {
    expect(() => parseAnitabiPoints("10380", [
      { ...BASE, id: " x " },
      { id: "x", name: "no geo" },
    ])).toThrow(/duplicate point id x/i);
    expect(() => parseAnitabiPoints("10380", [
      { id: "dup", name: "missing geo" },
      { id: " dup ", name: "also missing" },
    ])).toThrow(/duplicate point id dup/i);
  });

  it("uses the trimmed id and skips empty or whitespace-only ids", () => {
    const rows = parseAnitabiPoints("10380", [
      { ...BASE, id: " x " },
      { ...BASE, id: "   " },
      { ...BASE, id: "" },
      { ...BASE, id: "other" },
    ]);
    expect(rows.map((row) => row.id)).toEqual(["x", "other"]);
  });
});
