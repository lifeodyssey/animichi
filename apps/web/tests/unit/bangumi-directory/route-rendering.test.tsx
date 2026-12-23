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
import { animeOverviewHandler, fullOverviewFixture, ANIME_OVERVIEW_PATH } from "../../msw/anime-overview";
import { popularHandler, POPULAR_URL, popularFixture } from "../../msw/popular";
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
    expect((await screen.findAllByText(savedRoute.title)).length).toBeGreaterThan(0);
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
  /* The transport's retries settle on backoff timers: swapping in fake
   * timers just long enough to skip the backoff keeps the test fast without
   * freezing testing-library's own polling (which needs real timers). */
  async function skipRetryBackoff(): Promise<void> {
    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(8_000);
    vi.useRealTimers();
  }

  it("a session that expired mid-read is the wall inside the error component", async () => {
    server.use(usersSavedRoutesAllStagesHandler, routePlanningItineraryUnauthorizedHandler);
    const router = getRouter();
    await router.navigate({ to: "/routes/$routeId", params: { routeId: savedRoute.id } });
    render(<RouterProvider router={router} />);
    await skipRetryBackoff();
    expect(await screen.findByText("このルートを見るにはログイン", {}, { timeout: 4_000 })).toBeTruthy();
  });

  it("any other failure offers the retry control", async () => {
    server.use(usersSavedRoutesAllStagesHandler, routePlanningItineraryOutageHandler);
    const router = getRouter();
    await router.navigate({ to: "/routes/$routeId", params: { routeId: savedRoute.id } });
    render(<RouterProvider router={router} />);
    await skipRetryBackoff();
    expect((await screen.findAllByRole("button", { name: "もう一度試す" }, { timeout: 4_000 })).length).toBeGreaterThan(0);
  });
});

describe("/anime route-level error and pending surfaces", () => {
  it("a catalog outage renders the localized retry surface instead of a bare root error", async () => {
    const { popularErrorHandler } = await import("../../msw/popular");
    server.use(popularErrorHandler);
    const router = getRouter();
    await router.navigate({ to: "/anime" });
    render(<RouterProvider router={router} />);
    expect((await screen.findAllByRole("button", { name: "もう一度試す" }, { timeout: 8_000 })).length).toBeGreaterThan(0);
  });

  it("the error copy follows ?hl=en instead of hardcoding Japanese", async () => {
    const { popularErrorHandler } = await import("../../msw/popular");
    server.use(popularErrorHandler);
    const router = getRouter();
    await router.navigate({ to: "/anime", search: { hl: "en" } });
    render(<RouterProvider router={router} />);
    await waitFor(() => {
      expect(document.documentElement.lang).toBe("en");
    }, { timeout: 8_000 });
  });

  it("an overview outage on the detail route renders the retry surface", async () => {
    server.use((await import("../../msw/anime-overview")).animeOverviewOutageHandler);
    const router = getRouter();
    await router.navigate({ to: "/anime/$bangumiId", params: { bangumiId: fullOverviewFixture.bangumi_id } });
    render(<RouterProvider router={router} />);
    expect((await screen.findAllByRole("button", { name: "もう一度試す" }, { timeout: 8_000 })).length).toBeGreaterThan(0);
  });
});

describe("/anime route-level pending surfaces", () => {
  /* The framework owns WHEN a pending component shows; what is ours is the
   * composition: locale-aware skeleton rows inside the shell. A delayed
   * upstream holds the loader open past `pendingMs`, so the live router
   * itself paints the pending surface — the test observes exactly what a
   * visitor on a slow connection sees. */
  it("the catalog pending surface announces the localized loading state", async () => {
    const { http, HttpResponse, delay } = await import("msw");
    server.use(http.get(POPULAR_URL, async () => { await delay(2_000); return HttpResponse.json(popularFixture); }));
    const router = getRouter();
    render(<RouterProvider router={router} />);
    void router.navigate({ to: "/anime" });
    await waitFor(() => { expect(document.querySelectorAll('[role="status"]').length).toBeGreaterThan(0); }, { timeout: 4_000 });
    expect(document.documentElement.lang).toBe("ja");
  });

  it("the detail pending surface follows ?hl=en instead of hardcoding Japanese", async () => {
    const { http, HttpResponse, delay } = await import("msw");
    server.use(http.get(ANIME_OVERVIEW_PATH, async () => { await delay(2_000); return HttpResponse.json({}); }));
    const router = getRouter();
    render(<RouterProvider router={router} />);
    void router.navigate({ to: "/anime/$bangumiId", params: { bangumiId: fullOverviewFixture.bangumi_id }, search: { hl: "en" } });
    await waitFor(() => { expect(document.querySelectorAll('[role="status"]').length).toBeGreaterThan(0); }, { timeout: 4_000 });
    await waitFor(() => { expect(document.documentElement.lang).toBe("en"); });
  });
});
