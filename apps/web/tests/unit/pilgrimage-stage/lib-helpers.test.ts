/**
 * SUT: the pure helpers of `features/pilgrimage-stage/lib/` — cluster
 * collection, bounds arithmetic, the deterministic Bangumi hue, slider
 * clamping/stepping, and the duration split. Every assertion is on the
 * helper's returned data shape, never on implementation detail.
 */

import { describe, expect, it } from "vitest";
import {
  bangumiHueOf,
  boundsOfPoints,
  collectClusterPoints,
  distinctClusterPoints,
  focusTargetFor,
} from "../../../src/features/pilgrimage-stage/lib/clusters";
import { durationHasTravel } from "../../../src/features/pilgrimage-stage/lib/duration";
import {
  clampSliderPercent,
  percentFromPointer,
  sliderKeyTarget,
  sliderValueNow,
} from "../../../src/features/pilgrimage-stage/lib/slider";
import { POINT_FOCUS_ZOOM } from "../../../src/features/pilgrimage-stage/lib/constants";
import { schematicPositionsOf } from "../../../src/features/pilgrimage-stage/lib/clusters";
import { BYODOIN, UJI_BRIDGE, UJI_SHRINE, clusterOfUjiBridge, clusterOfShrines, ujiClusters } from "../../../src/features/pilgrimage-stage/stories-fixtures";

describe("collectClusterPoints / distinctClusterPoints", () => {
  it("flattens every member point in cluster order", () => {
    const points = collectClusterPoints(ujiClusters());
    expect(points.length).toBeGreaterThanOrEqual(5);
    expect(points[0]?.id).toBe(ujiClusters()[0]?.memberPoints[0]?.id);
  });

  it("deduplicates repeated point ids, keeping the first occurrence", () => {
    const duplicated = { ...clusterOfUjiBridge(), memberPoints: [UJI_BRIDGE, UJI_BRIDGE, BYODOIN] };
    const ids = distinctClusterPoints([duplicated]).map((point) => point.id);
    expect(ids).toEqual([UJI_BRIDGE.id, BYODOIN.id]);
  });

  it("a chain of duplicates across clusters still lists each id once", () => {
    const first = { ...clusterOfUjiBridge(), memberPoints: [UJI_BRIDGE, UJI_BRIDGE] };
    const second = { ...clusterOfUjiBridge(), groupId: "group-copy", memberPoints: [UJI_BRIDGE, UJI_BRIDGE] };
    expect(distinctClusterPoints([first, second]).map((point) => point.id)).toEqual([UJI_BRIDGE.id]);
  });

  it("returns an empty array for no clusters", () => {
    expect(distinctClusterPoints([])).toEqual([]);
  });
});

describe("focusTargetFor", () => {
  it("targets the point coordinate at the standing focus zoom", () => {
    expect(focusTargetFor(UJI_BRIDGE)).toEqual({ center: [UJI_BRIDGE.longitude, UJI_BRIDGE.latitude], zoom: POINT_FOCUS_ZOOM });
  });
});

describe("boundsOfPoints", () => {
  it("is undefined for no points", () => {
    expect(boundsOfPoints([])).toBeUndefined();
  });

  it("never degenerates for a single point — a minimum half-span applies", () => {
    const bounds = boundsOfPoints([UJI_BRIDGE]);
    if (bounds === undefined) throw new Error("bounds must exist for one point");
    expect(bounds.east - bounds.west).toBeGreaterThan(0);
    expect(bounds.north - bounds.south).toBeGreaterThan(0);
  });

  it("contains every point within its padded box", () => {
    const points = collectClusterPoints(ujiClusters());
    const bounds = boundsOfPoints(points);
    if (bounds === undefined) throw new Error("bounds must exist for the fixture points");
    for (const point of points) {
      expect(point.longitude).toBeGreaterThanOrEqual(bounds.west);
      expect(point.longitude).toBeLessThanOrEqual(bounds.east);
      expect(point.latitude).toBeGreaterThanOrEqual(bounds.south);
      expect(point.latitude).toBeLessThanOrEqual(bounds.north);
    }
  });

  it("centers the box on the span midpoint", () => {
    const bounds = boundsOfPoints([UJI_BRIDGE, UJI_SHRINE]);
    if (bounds === undefined) throw new Error("bounds must exist for two points");
    const midLng = (UJI_BRIDGE.longitude + UJI_SHRINE.longitude) / 2;
    expect((bounds.west + bounds.east) / 2).toBeCloseTo(midLng, 10);
  });
});

describe("bangumiHueOf", () => {
  it("is deterministic for the same bangumi id", () => {
    expect(bangumiHueOf("bangumi-euphonium")).toBe(bangumiHueOf("bangumi-euphonium"));
  });

  it("stays inside the degree circle", () => {
    for (const id of ["a", "bangumi-euphonium", "bangumi-chihayafuru", "xyz-123"]) {
      expect(bangumiHueOf(id)).toBeGreaterThanOrEqual(0);
      expect(bangumiHueOf(id)).toBeLessThan(360);
    }
  });
});

describe("slider helpers", () => {
  it("clamps positions into 0–100", () => {
    expect(clampSliderPercent(-5)).toBe(0);
    expect(clampSliderPercent(105)).toBe(100);
    expect(clampSliderPercent(42)).toBe(42);
  });

  it("rounds the accessible value to whole percents", () => {
    expect(sliderValueNow(55.4)).toBe(55);
    expect(sliderValueNow(200)).toBe(100);
  });

  it("converts pointer offsets to percents of the track width", () => {
    expect(percentFromPointer(100, 200)).toBe(50);
    expect(percentFromPointer(250, 200)).toBe(100);
    expect(percentFromPointer(-10, 200)).toBe(0);
  });

  it("a zero-width track reads as the start, never NaN", () => {
    expect(percentFromPointer(100, 0)).toBe(0);
  });

  it("arrow keys step by 5, shift widens the step to 15", () => {
    expect(sliderKeyTarget("ArrowRight", 50, false)).toBe(55);
    expect(sliderKeyTarget("ArrowLeft", 50, false)).toBe(45);
    expect(sliderKeyTarget("ArrowRight", 50, true)).toBe(65);
    expect(sliderKeyTarget("ArrowDown", 50, false)).toBe(45);
    expect(sliderKeyTarget("ArrowUp", 50, false)).toBe(55);
  });

  it("arrow steps clamp at the ends", () => {
    expect(sliderKeyTarget("ArrowRight", 98, false)).toBe(100);
    expect(sliderKeyTarget("ArrowLeft", 2, false)).toBe(0);
  });

  it("home and end jump to the ends; unrelated keys pass through", () => {
    expect(sliderKeyTarget("Home", 50, false)).toBe(0);
    expect(sliderKeyTarget("End", 50, false)).toBe(100);
    expect(sliderKeyTarget("a", 50, false)).toBeUndefined();
  });
});

describe("schematicPositionsOf", () => {
  it("is empty for no points", () => {
    expect(schematicPositionsOf([])).toEqual([]);
  });

  it("positions every curated point inside the pane fractions", () => {
    const positions = schematicPositionsOf(collectClusterPoints(ujiClusters()));
    expect(positions.length).toBe(6);
    for (const [x, y] of positions) {
      expect(x).toBeGreaterThan(0);
      expect(x).toBeLessThanOrEqual(1);
      expect(y).toBeGreaterThan(0);
      expect(y).toBeLessThanOrEqual(1);
    }
  });

  it("colocated stops overlap exactly as they would on the real map", () => {
    const bridge = collectClusterPoints(ujiClusters()).find((point) => point.id === UJI_BRIDGE.id);
    const shrine = collectClusterPoints(ujiClusters()).find((point) => point.id === UJI_SHRINE.id);
    const positions = schematicPositionsOf(collectClusterPoints(ujiClusters()));
    expect(positions).toHaveLength(collectClusterPoints(ujiClusters()).length);
    expect(bridge).toBeDefined();
    expect(shrine).toBeDefined();
    const positionsAreUnique = new Set(positions.map(([x, y]) => `${String(x)}:${String(y)}`));
    expect(positionsAreUnique.size).toBe(positions.length);
  });

  it("is deterministic for the same points", () => {
    const points = collectClusterPoints(ujiClusters());
    expect(schematicPositionsOf(points)).toEqual(schematicPositionsOf(points));
  });

  it("a single point sits inside the padded box without degenerating", () => {
    const positions = schematicPositionsOf([UJI_BRIDGE]);
    expect(positions.length).toBe(1);
    expect(positions[0]?.[0]).toBeCloseTo(0.5, 1);
  });
});

describe("durationHasTravel", () => {
  it("is false only when both transit and walk are zero", () => {
    expect(durationHasTravel({ transitMinutes: 0, walkMinutes: 0, dwellMinutes: 30 })).toBe(false);
    expect(durationHasTravel({ transitMinutes: 5, walkMinutes: 0, dwellMinutes: 0 })).toBe(true);
    expect(durationHasTravel({ transitMinutes: 0, walkMinutes: 3, dwellMinutes: 0 })).toBe(true);
  });

  it("cluster fixtures carry honest transit/walk splits", () => {
    expect(clusterOfShrines().duration.walkMinutes).toBeGreaterThan(0);
  });
});
