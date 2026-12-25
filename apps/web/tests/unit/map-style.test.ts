import { describe, expect, it } from "vitest";
import { createDevMockMapStyle, createMapStyle, createOfflineMapStyle } from "../../src/lib/map/map-style";

const source = (style: ReturnType<typeof createMapStyle>) => {
  return style.sources.protomaps;
};

describe("createMapStyle", () => {
  it("emits a version-8 style with a protomaps source and Japanese label layers", () => {
    const style = createMapStyle("pmtiles");
    expect(style.version).toBe(8);
    expect(style.layers.length).toBeGreaterThan(0);
    expect(source(style)).toBeDefined();
    expect(style.glyphs).toBe("/tiles/fonts/{fontstack}/{range}.pbf");
    expect(style.sprite).toBe("/tiles/sprites/v4/light");
  });

  it("references the pmtiles archive via the pmtiles:// protocol by default", () => {
    const built = source(createMapStyle("pmtiles"));
    expect(built).toMatchObject({ type: "vector", url: "pmtiles:///tiles/japan.pmtiles" });
  });

  it("points the worker mode at the ZXY endpoint instead", () => {
    const built = source(createMapStyle("worker"));
    expect(built).toMatchObject({ type: "vector", tiles: ["/tiles/{z}/{x}/{y}.mvt"] });
  });

  it("honors a custom pmtiles path for bbox-coverage checks", () => {
    const built = source(createMapStyle("pmtiles", "/tiles/missing.pmtiles"));
    expect(built).toMatchObject({ url: "pmtiles:///tiles/missing.pmtiles" });
  });

  it("returns a tile-free ground style for dev mock offline mode", () => {
    const style = createOfflineMapStyle();
    expect(style.version).toBe(8);
    expect(style.sources).toEqual({});
    expect(style.layers).toEqual([
      {
        id: "background",
        type: "background",
        paint: { "background-color": "#f2eee2" },
      },
    ]);
  });
});

describe("createDevMockMapStyle", () => {
  it("paints warm Kyoto Washi fills and Japanese-first labels for the showcase map", () => {
    const style = createDevMockMapStyle();
    const background = style.layers.find((layer) => layer.id === "background");
    expect(background).toMatchObject({ type: "background", paint: { "background-color": "#f5f1eb" } });
    const water = style.layers.find((layer) => layer.id === "water");
    expect(water).toMatchObject({ type: "fill", paint: { "fill-color": "#c5d9df" } });
    const place = style.layers.find((layer) => layer.id === "place-city");
    expect(JSON.stringify(place)).toContain("name:ja");
    expect(JSON.stringify(style)).not.toContain("name_en");
  });
});
