import { describe, expect, it, vi } from "vitest";
import type { Point } from "../src/types";
import type { Env } from "../src/index";
import {
  CURATED_STOP_LIMIT,
  CatalogItineraryPlanner,
  MAX_ITINERARY_POINTS,
  MAX_SWAP_CANDIDATES,
} from "../src/domain/itinerary/catalog-itinerary-planner";
import { planGuestItineraryV2 } from "../src/application/guest-itinerary-v2";
import type { ItineraryPoint, PointsForRoutePort } from "../src/application/plan-itinerary";
import { handleGuestItineraryV2 } from "../src/adapters/inbound/http/v2-itinerary";
import { catalogRequest } from "./catalog-request";

function point(id: string, latitude = 35, longitude = 135): Point {
  return { id, name: `Point ${id}`, bangumi_id: "b-1", screenshot_url: `${id}.jpg`, latitude, longitude };
}

function points(count: number, latitude = 35): Point[] {
  return Array.from({ length: count }, (_, index) => point(`p${String(index).padStart(3, "0")}`, latitude + index * 0.02));
}

function plannerWith(pointsInput: readonly Point[], extra: Partial<Parameters<CatalogItineraryPlanner["plan"]>[0]> = {}) {
  const outcome = new CatalogItineraryPlanner().plan({ draftId: "d-1", points: pointsInput, ...extra });
  if (outcome.kind !== "planned") throw new Error("expected a planned draft");
  return outcome.draft;
}

function fakePort(rows: ItineraryPoint[]): PointsForRoutePort {
  return { loadPoints: (ids) => Promise.resolve(rows.filter((row) => ids.includes(row.id))) };
}

function connectedDeps(rows: ItineraryPoint[]) {
  return {
    connect: () => Promise.resolve({
      port: fakePort(rows),
      [Symbol.asyncDispose]: (): Promise<void> => Promise.resolve(),
    }),
    draftId: () => "d-1",
  };
}

describe("CatalogItineraryPlanner — colocation and deterministic identity", () => {
  it("groups Points within 15m and preserves the alphabetically-first member id", () => {
    const draft = plannerWith([
      point("b", 35, 135),
      point("a", 35.00005, 135),
      point("c", 35.01, 135),
    ]);
    expect(draft.stops).toHaveLength(2);
    expect(draft.stops[0]?.group.groupId).toBe("a");
    expect(draft.stops[0]?.group.anchorPointId).toBe("a");
    expect(draft.stops[0]?.group.points.map((item) => item.id)).toEqual(["b", "a"]);
  });

  it("includes a Point just inside 15m and excludes a farther one", () => {
    const draft = plannerWith([point("a", 35, 135), point("b", 35.0001348, 135), point("c", 35.001, 135)]);
    expect(draft.stops.map((stop) => stop.group.points.length)).toEqual([2, 1]);
  });

  it("bounds swap candidates to the three nearest non-anchor members and keeps anchor membership", () => {
    const members = [
      point("a", 35, 135),
      point("b", 35.00001, 135),
      point("c", 35.00002, 135),
      point("d", 35.00003, 135),
      point("e", 35.00004, 135),
    ];
    const group = plannerWith(members).stops[0]?.group;
    expect(group?.anchorPointId).toBe("a");
    expect(group?.points.some((item) => item.id === group.anchorPointId)).toBe(true);
    expect(group?.swapCandidates).toHaveLength(MAX_SWAP_CANDIDATES);
    expect(group?.swapCandidates.map((item) => item.id)).toEqual(["b", "c", "d"]);
  });

  it("breaks an equal-distance candidate tie by Point id", () => {
    const draft = plannerWith([point("a", 35, 135), point("z", 35, 135), point("b", 35, 135)]);
    expect(draft.stops[0]?.group.swapCandidates.map((item) => item.id)).toEqual(["b", "z"]);
  });
});

describe("CatalogItineraryPlanner — caps and selection", () => {
  it("caps the whole Itinerary at 50 Points and the curated stops at 6", () => {
    const draft = plannerWith(points(60));
    expect(draft.totalPointCount).toBe(MAX_ITINERARY_POINTS);
    expect(draft.stops.length).toBeLessThanOrEqual(CURATED_STOP_LIMIT);
    expect(draft.stops).toHaveLength(CURATED_STOP_LIMIT);
  });

  it("orders by pointIds, drops unknown ids, dedupes ids, and dedupes input Points", () => {
    const draft = plannerWith([point("a"), point("b", 36, 136), point("a")], { pointIds: ["b", "missing", "b", "a"] });
    expect(draft.totalPointCount).toBe(2);
    expect(draft.stops.map((stop) => stop.group.anchorPointId)).toEqual(["a", "b"]);
  });

  it("starts nearest-neighbor ordering at the cluster nearest a coordinate origin", () => {
    const draft = plannerWith([point("a", 35, 135), point("z", 36, 136)], { origin: { lat: 36, lng: 136 } });
    expect(draft.stops[0]?.group.anchorPointId).toBe("z");
  });

  it("ignores a named-place origin string and reports no_known_points for empty or all-unknown requests", () => {
    const named = plannerWith([point("a", 35, 135)], { origin: "Kyoto" });
    expect(named.stops[0]?.group.anchorPointId).toBe("a");
    const planner = new CatalogItineraryPlanner();
    expect(planner.plan({ draftId: "d-1", points: [] })).toEqual({ kind: "no_known_points", missingPointIds: [] });
    expect(planner.plan({ draftId: "d-1", points: [point("a")], pointIds: ["ghost", "missing", "ghost"] }))
      .toEqual({ kind: "no_known_points", missingPointIds: ["ghost", "missing"] });
  });
});

describe("CatalogItineraryPlanner — transit/walk split and swap", () => {
  it("splits short legs into walkMinutes and long legs into transitMinutes", () => {
    const near = plannerWith([point("a", 35, 135), point("b", 35.005, 135)]);
    const far = plannerWith([point("a", 35, 135), point("b", 35.03, 135)]);
    expect(near.stops[1]?.duration.walkMinutes).toBeGreaterThan(0);
    expect(near.stops[1]?.duration.transitMinutes).toBe(0);
    expect(far.stops[1]?.duration.transitMinutes).toBeGreaterThan(0);
    expect(far.stops[1]?.duration.walkMinutes).toBe(0);
    expect(far.duration.transitMinutes).toBe(far.stops[1]?.duration.transitMinutes);
    expect(far.duration.dwellMinutes).toBe((far.stops[0]?.duration.dwellMinutes ?? 0) + (far.stops[1]?.duration.dwellMinutes ?? 0));
  });

  it("swaps an anchor for one of its candidates and rejects a non-candidate", () => {
    const planner = new CatalogItineraryPlanner();
    const group = plannerWith([point("a", 35, 135), point("b", 35.00001, 135), point("c", 35.00002, 135)]).stops[0]?.group;
    if (group === undefined) throw new Error("group missing");
    const swapped = planner.swapStop("s-1", group, "b");
    expect(swapped).toMatchObject({ outcome: "swapped", group: { anchorPointId: "b" }, undoToken: "s-1:a:b" });
    expect(swapped.outcome === "swapped" && swapped.group.swapCandidates.map((item) => item.id)).toEqual(["a", "c"]);
    expect(planner.swapStop("s-1", group, "missing")).toEqual({ outcome: "rejected", reason: "not_a_candidate" });
  });

  it("drops a missing old anchor from swap candidates without failing the swap", () => {
    const planner = new CatalogItineraryPlanner();
    const group = {
      groupId: "g", anchorPointId: "gone", points: [point("b"), point("c")], swapCandidates: [point("b"), point("c")],
    };
    const swapped = planner.swapStop("s-1", group, "b");
    expect(swapped.outcome === "swapped" && swapped.group.swapCandidates.map((item) => item.id)).toEqual(["c"]);
  });
});

describe("guest itinerary v2 application and HTTP boundary", () => {
  it("loads Points through the port and returns a validated draft outcome", async () => {
    const rows: ItineraryPoint[] = [point("b"), point("a", 35.00005)];
    const outcome = await planGuestItineraryV2(fakePort(rows), { pointIds: ["a", "b"] }, { draftId: "d-9" });
    expect(outcome).toMatchObject({ kind: "planned", draft: { type: "itinerary_draft", draftId: "d-9", totalPointCount: 2 } });
  });

  it("answers 400 for invalid JSON and invalid schema, and 200 for a valid plan", async () => {
    const deps = connectedDeps([point("a")]);
    const badJson = await handleGuestItineraryV2(new Request("https://catalog.test/catalog/v2/itinerary", { method: "POST", body: "{" }), deps);
    expect(badJson.status).toBe(400);
    const badShape = await handleGuestItineraryV2(new Request("https://catalog.test/catalog/v2/itinerary", { method: "POST", body: "{}" }), deps);
    expect(badShape.status).toBe(400);
    const ok = await handleGuestItineraryV2(new Request("https://catalog.test/catalog/v2/itinerary", {
      method: "POST", body: JSON.stringify({ pointIds: ["a"] }),
    }), deps);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ type: "itinerary_draft", totalPointCount: 1 });
    const planner = new CatalogItineraryPlanner();
    vi.spyOn(planner, "plan").mockReturnValue({
      kind: "planned", draft: { ...plannerWith([point("a")]), totalPointCount: 51 },
    });
    const invalid = await handleGuestItineraryV2(new Request("https://catalog.test/catalog/v2/itinerary", {
      method: "POST", body: JSON.stringify({ pointIds: ["a"] }),
    }), { ...deps, planner });
    expect(invalid.status).toBe(500);
  });

  it("answers a non-retryable invalid_input boundary for all-unknown pointIds", async () => {
    const deps = connectedDeps([point("a")]);
    const response = await handleGuestItineraryV2(new Request("https://catalog.test/catalog/v2/itinerary", {
      method: "POST", body: JSON.stringify({ pointIds: ["ghost", "missing"] }),
    }), deps);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      error: "invalid_input", retryable: false, missingPointIds: ["ghost", "missing"],
    });
  });

  it("returns 503 when the catalog database is not configured", async () => {
    const response = await catalogRequest("/catalog/v2/itinerary", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pointIds: ["a"] }),
    }, { ENVIRONMENT: "test" } satisfies Env);
    expect(response.status).toBe(503);
  });
});
