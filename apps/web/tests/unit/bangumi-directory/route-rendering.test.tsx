/**
 * @vitest-environment jsdom
 *
 * SUT: the three route files end to end through the real router tree — the
 * component bodies, loaderDeps, heads and error surfaces that only the
 * framework's own pipeline executes.
 */
import { RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getRouter } from "../../../src/router";
import { setLanguages } from "../_i18n";
import { server } from "../../msw/node";
import { animeOverviewHandler, fullOverviewFixture } from "../../msw/anime-overview";
import { popularHandler } from "../../msw/popular";
import { routePlanningItineraryHandler, routePlanningItineraryOutageHandler, routePlanningItineraryUnauthorizedHandler } from "../../msw/route-planning-itinerary";
import { usersSavedRoutesAllStagesHandler, usersSavedRoutesUnauthorizedHandler, savedRoute } from "../../msw/users";


vi.mock("../../../src/lib/auth/session", () => ({ useAuthStatus: () => "authenticated" }));

beforeEach(() => { setLanguages(["ja"]); });
afterEach(cleanup);

describe("/anime through the router", () => {
  it("renders the catalog page for a visitor", async () => {
    server.use(popularHandler);
    const router = getRouter();
    await router.navigate({ to: "/anime" });
    render(<RouterProvider router={router} />);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/anime");
    });
    expect(await screen.findByText("Your Name")).toBeTruthy();
  });

  it("honors the hl search param through loaderDeps", async () => {
    server.use(popularHandler);
    const router = getRouter();
    await router.navigate({ to: "/anime", search: { hl: "zh" } });
    render(<RouterProvider router={router} />);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/anime");
    });
    expect(await screen.findByText("Your Name")).toBeTruthy();
    expect(document.documentElement.lang).toBe("zh");
  });
});

describe("/anime/$bangumiId through the router", () => {
  it("renders the directory rows of the work", async () => {
    server.use(animeOverviewHandler);
    const router = getRouter();
    await router.navigate({ to: "/anime/$bangumiId", params: { bangumiId: fullOverviewFixture.bangumi_id } });
    render(<RouterProvider router={router} />);
    expect(await screen.findByText("Suga Shrine Stairs")).toBeTruthy();
  });
});

describe("/routes/$routeId through the router", () => {
  it("renders the owner's timetable", async () => {
    server.use(usersSavedRoutesAllStagesHandler, routePlanningItineraryHandler);
    const router = getRouter();
    await router.navigate({ to: "/routes/$routeId", params: { routeId: savedRoute.id } });
    render(<RouterProvider router={router} />);
    expect(await screen.findByText(savedRoute.title)).toBeTruthy();
  });

  it("a visitor with no session meets the wall inside the route component", async () => {
    server.use(usersSavedRoutesUnauthorizedHandler);
    const router = getRouter();
    await router.navigate({ to: "/routes/$routeId", params: { routeId: savedRoute.id } });
    render(<RouterProvider router={router} />);
    expect(await screen.findByText("このルートを見るにはログイン")).toBeTruthy();
  });
});

describe("the route error surfaces through the router's error boundary", () => {
  // Both failures arrive only after the transport's retries settle, so these
  // assertions carry the timebox that settling takes.
  it("a session that expired mid-read is the wall inside the error component", { timeout: 20_000 }, async () => {
    server.use(usersSavedRoutesAllStagesHandler, routePlanningItineraryUnauthorizedHandler);
    const router = getRouter();
    await router.navigate({ to: "/routes/$routeId", params: { routeId: savedRoute.id } });
    render(<RouterProvider router={router} />);
    expect(await screen.findByText("このルートを見るにはログイン", {}, { timeout: 15_000 })).toBeTruthy();
  });

  it("any other failure offers the retry control", { timeout: 20_000 }, async () => {
    server.use(usersSavedRoutesAllStagesHandler, routePlanningItineraryOutageHandler);
    const router = getRouter();
    await router.navigate({ to: "/routes/$routeId", params: { routeId: savedRoute.id } });
    render(<RouterProvider router={router} />);
    expect((await screen.findAllByRole("button", { name: "もう一度試す" }, { timeout: 15_000 })).length).toBeGreaterThan(0);
  });
});
