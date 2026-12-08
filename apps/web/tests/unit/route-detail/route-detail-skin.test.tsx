/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RouteDetailPendingState } from "../../../src/features/route-detail/components/RouteDetailStates";
import { RouteDetailView } from "../../../src/features/route-detail/components/RouteDetailView";
import type { RouteDetail } from "../../../src/features/route-detail/lib/data-state";
import { AppRouterContext } from "../_router";
import { setLanguages } from "../_i18n";
import { makeItinerary, makeRouteDetail } from "./make-route-detail";

afterEach(cleanup);

const NOW = new Date("2026-07-20T09:00:00");

function renderView(overrides: Partial<RouteDetail> = {}) {
  return render(<RouteDetailView detail={makeRouteDetail(overrides)} locale="ja" now={NOW}>plan</RouteDetailView>);
}

/** The rendered skin: every restored element must actually wear its class. */
describe("route-detail skin bindings", () => {
  it("dresses the page shell and the hero as a canvas card", () => {
    renderView();
    expect(screen.getByRole("main").className).toBe("route-detail");
    expect(screen.getByRole("banner").className).toBe("route-card route-hero");
    expect(screen.getByRole("heading", { level: 1 }).className).toBe("route-hero__title");
  });

  it("dresses the 完走 badge as a gold pill", () => {
    renderView({ status: "completed" });
    expect(screen.getByText(/完走/).className).toBe("route-pill route-pill--gold route-hero__badge");
  });

  it("dresses the today gold bar", () => {
    renderView({ scheduledDate: "2026-07-20" });
    expect(screen.getByRole("link", { name: /巡礼日/ }).className).toBe("route-goldbar");
  });

  it("dresses the plan and the empty route as one panel", () => {
    renderView();
    expect(screen.getByText("plan").className).toBe("route-card route-panel");
    renderView({ itinerary: makeItinerary([]) });
    expect(screen.getByText("このルートにはまだ地点がありません").parentElement?.className).toBe("route-card route-panel");
  });

  it("dresses the pending route as the two cards it becomes, breathing", () => {
    setLanguages(["en-US"]);
    render(<AppRouterContext><RouteDetailPendingState /></AppRouterContext>);
    const main = screen.getByRole("status", { name: "Loading" });
    expect(main.className).toBe("route-detail");
    expect([...main.children].map((child) => child.className))
      .toEqual(["route-skeleton route-skeleton--hero", "route-skeleton route-skeleton--panel"]);
  });
});
