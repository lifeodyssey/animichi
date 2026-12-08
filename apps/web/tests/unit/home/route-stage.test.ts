/**
 * SUT: `features/my-routes/lib/route-stage` — the pure mapping from a saved
 * route's lifecycle status to the stage label and next step the home list
 * shows, and the list order.
 */
import { describe, expect, it } from "vitest";
import type { SavedRoute } from "@animichi/contract";
import {
  nextDestination,
  nextStepCopyKey,
  orderSavedRoutes,
  stageCopyKey,
} from "../../../src/features/my-routes/lib/route-stage";

function savedRoute(id: string, status: SavedRoute["status"], updatedAt: string): SavedRoute {
  return { id, title: id, point_ids: ["p1"], status, saved_at: null, updated_at: updatedAt };
}

const DRAFT = savedRoute("11111111-1111-4111-8111-111111111111", "draft", "2026-07-15T00:00:00.000Z");
const SAVED = savedRoute("22222222-2222-4222-8222-222222222222", "saved", "2026-08-02T00:00:00.000Z");
const COMPLETED = savedRoute("33333333-3333-4333-8333-333333333333", "completed", "2026-07-20T00:00:00.000Z");

describe("route stage copy keys", () => {
  it.each([
    { route: DRAFT, stage: "stage_draft", step: "next_resume" },
    { route: SAVED, stage: "stage_saved", step: "next_start" },
    { route: COMPLETED, stage: "stage_completed", step: "next_revisit" },
  ])("maps $route.status to $stage and $step", ({ route, stage, step }) => {
    expect(stageCopyKey(route.status)).toBe(stage);
    expect(nextStepCopyKey(route.status)).toBe(step);
  });
});

describe("route next destination", () => {
  it("sends a draft back into the chat that edits it", () => {
    expect(nextDestination("draft")).toBe("chat");
  });

  it.each(["saved", "completed"] as const)("sends %s to the route detail page", (status) => {
    expect(nextDestination(status)).toBe("detail");
  });
});

describe("saved route order", () => {
  it("lists the most recently updated route first, whatever the wire order", () => {
    expect(orderSavedRoutes([DRAFT, COMPLETED, SAVED])).toEqual([SAVED, COMPLETED, DRAFT]);
  });

  it("leaves the caller's array untouched", () => {
    const wire: SavedRoute[] = [DRAFT, SAVED];
    orderSavedRoutes(wire);
    expect(wire).toEqual([DRAFT, SAVED]);
  });
});
