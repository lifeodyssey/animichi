/**
 * @vitest-environment jsdom
 *
 * SUT: `schematicMarkersOf` — the clustered schematic pin layout of the
 * zero-mock map preview. Contracts: overlapping pins merge into honest
 * stop-run labels, centroids never drift inside the overlap radius, only
 * the curated limit is plotted, and every pin reads inside the pane.
 */

import { describe, expect, it } from "vitest";
import type { Point } from "@animichi/contract";
import { activeMarkerIndexOf, schematicMarkersOf } from "../../../src/features/pilgrimage-stage/lib/clusters";
import { collectClusterPoints } from "../../../src/features/pilgrimage-stage/lib/clusters";
import { KEIHAN_UJI_STATION, OMI_JINGU, UJI_BRIDGE, ujiClusters } from "../../../src/features/pilgrimage-stage/stories-fixtures";

function syntheticPoint(id: string, latitude: number, longitude: number): Point {
  return { id, bangumi_id: "probe", name: id, title: id, screenshot_url: "", latitude, longitude };
}

describe("schematicMarkersOf", () => {
  it("is empty for no points", () => {
    expect(schematicMarkersOf([])).toEqual([]);
  });

  it("positions every marker inside the pane fractions", () => {
    const markers = schematicMarkersOf(collectClusterPoints(ujiClusters()));
    for (const marker of markers) {
      expect(marker.x).toBeGreaterThan(0);
      expect(marker.x).toBeLessThanOrEqual(1);
      expect(marker.y).toBeGreaterThan(0);
      expect(marker.y).toBeLessThanOrEqual(1);
    }
  });

  it("overlapping Uji pins merge into one stop-span badge so nothing is occluded", () => {
    const markers = schematicMarkersOf(collectClusterPoints(ujiClusters()));
    expect(markers.length).toBeLessThan(6);
    const spanBadge = markers.find((marker) => marker.label.includes("–"));
    expect(spanBadge).toBeDefined();
    expect(spanBadge?.label.startsWith("1–")).toBe(true);
  });

  it("no two markers overlap inside the pane", () => {
    const markers = schematicMarkersOf(collectClusterPoints(ujiClusters()));
    for (const [index, a] of markers.entries()) {
      for (const b of markers.slice(index + 1)) {
        expect(Math.hypot((a.x - b.x) / 0.06, (a.y - b.y) / 0.1)).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it("well-separated pins keep their individual stop numbers", () => {
    const markers = schematicMarkersOf([KEIHAN_UJI_STATION, OMI_JINGU]);
    expect(markers).toHaveLength(2);
    expect(markers[0]?.label).toBe("1");
    expect(markers[1]?.label).toBe("2");
  });

  it("is deterministic for the same points", () => {
    const points = collectClusterPoints(ujiClusters());
    expect(schematicMarkersOf(points)).toEqual(schematicMarkersOf(points));
  });

  it("a single point sits inside the padded box without degenerating", () => {
    const markers = schematicMarkersOf([UJI_BRIDGE]);
    expect(markers).toHaveLength(1);
    expect(markers[0]?.x).toBeCloseTo(0.5, 1);
    expect(markers[0]?.label).toBe("1");
  });
});

describe("schematicMarkersOf honest stop labels (B1)", () => {
  it("non-contiguous merged stops format as separate comma-joined runs", () => {
    // five pins in a line: 1,2 cluster tight, 3 isolated far, 4 isolated far, 5 lands with 1,2's group
    const close1 = syntheticPoint("p1", 35.0000, 135.0000);
    const close2 = syntheticPoint("p2", 35.0001, 135.0001);
    const far3 = syntheticPoint("p3", 35.3000, 135.0000);
    const far4 = syntheticPoint("p4", 35.0000, 135.3000);
    const close5 = syntheticPoint("p5", 35.0002, 135.0002);
    const labels = schematicMarkersOf([close1, close2, far3, far4, close5]).map((marker) => marker.label);
    expect(labels).toContain("1–2,5");
    expect(labels).toContain("3");
    expect(labels).toContain("4");
    expect(labels.join(",").split(",").flatMap((run) => run.split("–"))).not.toContain("6");
  });

  it("every plotted stop index appears exactly once across all labels", () => {
    const markers = schematicMarkersOf(collectClusterPoints(ujiClusters()));
    const stops = markers.flatMap((marker) => marker.label.split(",").flatMap((run) => {
      const parts = run.split("–").map(Number);
      const start = parts[0];
      const end = parts[1] ?? start;
      if (start === undefined || end === undefined) throw new Error("unreachable run shape");
      return Array.from({ length: end - start + 1 }, (_, i) => start + i);
    }));
    expect([...stops].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("a single merged pair formats as one span, not a comma list", () => {
    const a = syntheticPoint("a", 35.0, 135.0);
    const b = syntheticPoint("b", 35.0001, 135.0001);
    const labels = schematicMarkersOf([a, b]).map((marker) => marker.label);
    expect(labels).toEqual(["1–2"]);
  });
});

describe("schematicMarkersOf centroid convergence (B2)", () => {
  it("the drift probe converges: no rendered pair sits inside the overlap radius", () => {
    // p2 (center) and p3 stay separate in the greedy pass; p4 lands with p2 and
    // drifts its centroid inside the overlap radius of p3 — only the iterative
    // convergence pass can merge them, so this probes exactly that loop.
    const points = [
      syntheticPoint("p0", 35.0, 135.0),
      syntheticPoint("p1", 35.1, 135.1),
      syntheticPoint("p2", 35.05, 135.05),
      syntheticPoint("p3", 35.0587, 135.05),
      syntheticPoint("p4", 35.057, 135.05),
    ];
    const markers = schematicMarkersOf(points);
    for (const [index, a] of markers.entries()) {
      for (const b of markers.slice(index + 1)) {
        expect(Math.hypot((a.x - b.x) / 0.06, (a.y - b.y) / 0.1)).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it("points beyond the curated limit never crush the plotted pins into a corner", () => {
    const plotted = collectClusterPoints(ujiClusters());
    const farTail = syntheticPoint("tail", 43.0, 141.0);
    const withTail = schematicMarkersOf([...plotted, farTail]);
    const withoutTail = schematicMarkersOf(plotted);
    expect(withTail).toEqual(withoutTail);
  });
});

describe("schematicMarkersOf elliptical merge boundary (F6)", () => {
  it("merges pins inside the pin-diameter ellipse and separates those outside it", () => {
    /* Near the padded-bounds floor (0.004° tall × 0.8 usable) the vertical
     * semiaxis 0.10 corresponds to roughly 0.0005°: a pair 0.0004° apart is
     * inside it (circles overlap on every pane → merge), while 0.006° escapes
     * it (≈0.69 normalized → separate pins). */
    const nearA = syntheticPoint("na", 35.0, 135.0);
    const nearB = syntheticPoint("nb", 35.0004, 135.0);
    const farA = syntheticPoint("fa", 35.0, 135.0);
    const farB = syntheticPoint("fb", 35.006, 135.0);
    expect(schematicMarkersOf([nearA, nearB]).map((marker) => marker.label)).toEqual(["1–2"]);
    expect(schematicMarkersOf([farA, farB]).map((marker) => marker.label)).toEqual(["1", "2"]);
  });

  it("a horizontally adjacent pair inside the 0.06 semiaxis merges", () => {
    /* Same floor math horizontally: the 0.06 semiaxis is ≈0.0003° of
     * longitude, so a 0.0002° neighbor merges while a 0.002° one separates. */
    const east = syntheticPoint("e", 35.0, 135.0);
    const west = syntheticPoint("w", 35.0, 135.0002);
    const eastFar = syntheticPoint("ef", 35.0, 135.0);
    const westFar = syntheticPoint("wf", 35.0, 135.002);
    expect(schematicMarkersOf([east, west]).map((marker) => marker.label)).toEqual(["1–2"]);
    expect(schematicMarkersOf([eastFar, westFar]).map((marker) => marker.label)).toEqual(["1", "2"]);
  });
});

describe("activeMarkerIndexOf shared merged-pin lookup (F4)", () => {
  function mergedFixture() {
    const points = [syntheticPoint("s1", 35.0, 135.0), syntheticPoint("s2", 35.0001, 135.0001), syntheticPoint("s3", 35.3, 135.3)];
    const markers = schematicMarkersOf(points);
    return { points, markers };
  }

  it("selecting stop 1 OR stop 2 of a merged 1–2 badge highlights that badge", () => {
    const { points, markers } = mergedFixture();
    expect(markers.some((marker) => marker.label === "1–2")).toBe(true);
    expect(activeMarkerIndexOf(markers, points, "s1")).toBe(markers.findIndex((marker) => marker.label === "1–2"));
    expect(activeMarkerIndexOf(markers, points, "s2")).toBe(markers.findIndex((marker) => marker.label === "1–2"));
  });

  it("selecting stop 3 highlights the separate 3 marker, never the badge", () => {
    const { points, markers } = mergedFixture();
    const index = activeMarkerIndexOf(markers, points, "s3");
    expect(markers[index]?.label).toBe("3");
  });

  it("no selection lights the first marker, an unknown id lights nothing", () => {
    const { points, markers } = mergedFixture();
    expect(activeMarkerIndexOf(markers, points, undefined)).toBe(0);
    expect(activeMarkerIndexOf(markers, points, "ghost")).toBe(-1);
  });
});
