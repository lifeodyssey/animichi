import { describe, expect, it } from "vitest";
import { colocatePoints, curateClusters } from "../../../src/features/itinerary-session/curation";
import type { PointClusterView } from "../../../src/features/itinerary-session/contract";
import { POINT_A, POINT_B } from "./fixtures";

const POINT_C = { ...POINT_A, id: "c", latitude: 36, longitude: 136 };
const POINT_D = { ...POINT_B, id: "d", name: "Point D" };

function clusterOf(id: string, members: number, extra: Partial<PointClusterView> = {}): PointClusterView {
  const anchor = { ...POINT_A, id };
  const memberPoints = Array.from({ length: members }, (_, index) => ({ ...POINT_B, id: `${id}-m${String(index)}`, name: `member ${String(index)}` }));
  return {
    groupId: id,
    anchorPoint: anchor,
    memberPoints,
    swapCandidates: memberPoints.slice(0, 5),
    duration: { transitMinutes: 0, walkMinutes: 1, dwellMinutes: 2 },
    ...extra,
  };
}

function totalPoints(clusters: readonly PointClusterView[]): number {
  return clusters.reduce((total, cluster) => total + 1 + cluster.memberPoints.length, 0);
}

describe("itinerary-session curation", () => {
  it("colocates Points within 15m with deterministic anchor and ≤3 swap candidates", () => {
    const clusters = colocatePoints([POINT_B, POINT_A, POINT_C, POINT_D]);
    expect(clusters.map((cluster) => cluster.groupId)).toEqual(["a", "c"]);
    expect(clusters[0]?.anchorPoint.id).toBe("a");
    expect(clusters[0]?.memberPoints.map((point) => point.id)).toEqual(["b", "d"]);
    expect(clusters[0]?.swapCandidates.length).toBeLessThanOrEqual(3);
    expect(clusters[1]?.memberPoints).toEqual([]);
  });

  it("bounds clusters to 6 stops and 50 total Points while preserving anchors", () => {
    const many = Array.from({ length: 8 }, (_, index) => clusterOf(`g${String(index)}`, 1));
    expect(curateClusters(many)).toHaveLength(6);
    const huge = curateClusters([clusterOf("big", 60, { swapCandidates: [] })]);
    expect(totalPoints(huge)).toBe(50);
    expect(huge[0]?.anchorPoint.id).toBe("big");
    const dense = Array.from({ length: 5 }, (_, index) => clusterOf(`d${String(index)}`, 12));
    const curated = curateClusters(dense);
    expect(totalPoints(curated)).toBe(50);
    expect(curated).toHaveLength(4);
    expect(curated[3]?.memberPoints).toHaveLength(10);
    expect(curated[3]?.swapCandidates).toHaveLength(3);
  });

  it("keeps swap candidates that fall past the 50-Point member truncation boundary", () => {
    const full = clusterOf("big", 55);
    const tail = full.memberPoints.slice(-3);
    const withTail = { ...full, swapCandidates: tail };
    const [curated] = curateClusters([withTail]);
    expect(totalPoints(curated === undefined ? [] : [curated])).toBe(50);
    expect(curated?.memberPoints).toHaveLength(49);
    expect(curated?.swapCandidates.map((point) => point.id)).toEqual(tail.map((point) => point.id));
  });

  it("retains a rotated-in old anchor as a swap candidate when member truncation removes it", () => {
    const first = clusterOf("first", 48, { swapCandidates: [] });
    const oldAnchor = { ...POINT_A, id: "old" };
    const newAnchor = { ...POINT_A, id: "new" };
    const swapped: PointClusterView = {
      groupId: "g", anchorPoint: newAnchor, memberPoints: [oldAnchor], swapCandidates: [oldAnchor],
      duration: { transitMinutes: 1, walkMinutes: 2, dwellMinutes: 3 },
    };
    const curated = curateClusters([first, swapped]);
    expect(totalPoints(curated)).toBe(50);
    expect(curated[1]?.anchorPoint.id).toBe("new");
    expect(curated[1]?.memberPoints).toEqual([]);
    expect(curated[1]?.swapCandidates.map((point) => point.id)).toEqual(["old"]);
  });
});
