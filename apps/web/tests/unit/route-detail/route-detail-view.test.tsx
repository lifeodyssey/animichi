/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RouteDetailView } from "../../../src/features/route-detail/components/RouteDetailView";
import type { RouteDetail } from "../../../src/features/route-detail/lib/data-state";
import { makeItinerary, makeRouteDetail } from "./make-route-detail";

afterEach(cleanup);

const TODAY = new Date("2026-07-20T09:00:00");

function renderView(overrides: Partial<RouteDetail> = {}) {
  return render(<RouteDetailView detail={makeRouteDetail(overrides)} locale="ja" now={TODAY}><p>the plan</p></RouteDetailView>);
}

describe("RouteDetailView data-illuminated states", () => {
  it("shows the gold bar in the today state", () => {
    renderView({ scheduledDate: "2026-07-20" });
    expect(screen.getByRole("link", { name: /巡礼日/ })).toBeTruthy();
  });

  it("hides the gold bar in the weekday state", () => {
    renderView({ scheduledDate: "2026-07-19" });
    expect(screen.queryByRole("link", { name: /巡礼日/ })).toBeNull();
  });

  it("renders the 完走 badge over the plan in the completed state", () => {
    renderView({ status: "completed" });
    expect(screen.getByText("完走 0/2 ✓")).toBeTruthy();
    expect(screen.getByText("the plan")).toBeTruthy();
  });
});

describe("RouteDetailView plan", () => {
  it("shows the plan it is handed under the title", () => {
    renderView();
    expect(screen.getByText("the plan").closest(".route-card")).not.toBeNull();
    expect(screen.queryByText("このルートにはまだ地点がありません")).toBeNull();
  });

  it("renders the empty state in place of the plan when there is no stop to draw", () => {
    renderView({ itinerary: makeItinerary([]) });
    expect(screen.getByText("このルートにはまだ地点がありません")).toBeTruthy();
    expect(screen.queryByText("the plan")).toBeNull();
  });
});
