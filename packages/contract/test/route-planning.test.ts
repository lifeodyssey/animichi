/**
 * SUT: `RoutePlanningInput`, the request schema of the edge's signed-in
 * itinerary door (`src/route-planning.ts`). It must accept every saved route
 * (the users contract's own caps) and refuse anything past them.
 *
 * test-type: unit.
 */

import { describe, expect, it } from "vitest";
import { ROUTE_PLANNING_MAX_BODY_BYTES, ROUTE_PLANNING_PATH, RoutePlanningInput } from "../src/route-planning.js";
import { SaveSavedRouteInput } from "../src/users-contract.js";
import { AGENT_PATHS } from "../src/agent-paths.js";

const widest = { point_ids: Array.from({ length: 500 }, () => "あ".repeat(128)), origin: "あ".repeat(200) };

describe("RoutePlanningInput", () => {
  it("accepts the largest request a saved route can make", () => {
    expect(RoutePlanningInput.safeParse(widest).success).toBe(true);
  });

  it("accepts the point ids of the largest saved route", () => {
    const route = SaveSavedRouteInput.parse({ title: "t", point_ids: widest.point_ids });
    expect(RoutePlanningInput.safeParse({ point_ids: route.point_ids }).success).toBe(true);
  });

  it("fits the largest request inside the body cap", () => {
    expect(new TextEncoder().encode(JSON.stringify(widest)).byteLength).toBeLessThan(ROUTE_PLANNING_MAX_BODY_BYTES);
  });

  it("refuses a 501st point id", () => {
    expect(RoutePlanningInput.safeParse({ point_ids: Array.from({ length: 501 }, () => "p") }).success).toBe(false);
  });

  it("refuses a 129-character point id", () => {
    expect(RoutePlanningInput.safeParse({ point_ids: ["x".repeat(129)] }).success).toBe(false);
  });

  it("refuses a 201-character origin name", () => {
    expect(RoutePlanningInput.safeParse({ point_ids: ["p"], origin: "x".repeat(201) }).success).toBe(false);
  });

  it("is served at a path the Agent inventory advertises", () => {
    expect(AGENT_PATHS.some((entry) => entry.method === "POST" && entry.path === ROUTE_PLANNING_PATH)).toBe(true);
  });
});
