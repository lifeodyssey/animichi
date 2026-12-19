/**
 * @vitest-environment jsdom
 */
import { RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSavedRouteOptions, listSavedRoutesOptions, liveRouteDetailPort, planItineraryOptions } from "../../../src/features/route-detail/hooks";
import { getRouter } from "../../../src/router";
import { setLanguages } from "../_i18n";
import { plannedItineraryFixture, ROUTE_PLANNING_URL } from "../../msw/fixtures";
import { routePlanningItineraryHandler, routePlanningItineraryWithOrder } from "../../msw/route-planning-itinerary";
import { server } from "../../msw/node";
import {
  COMPLETED_ROUTE_ID,
  EMPTY_ROUTE_ID,
  SAVED_ROUTE_ID,
  USER_SAVED_ROUTE_URL,
  USER_SAVED_ROUTES_URL,
  userSavedRouteHandler,
  userSavedRouteNotOwnedHandler,
  userSavedRouteOutageHandler,
  userSavedRoutesHandler,
} from "../../msw/user-routes";

function makeDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => { resolve = res; });
  return { promise, resolve };
}

function seedSavedRouteList(router: ReturnType<typeof getRouter>, pointIds: readonly string[]) {
  router.options.context.queryClient.setQueryData(listSavedRoutesOptions().queryKey, {
    saved_routes: [{ id: SAVED_ROUTE_ID, title: "Suga Shrine loop", point_ids: [...pointIds], status: "saved", saved_at: null, updated_at: "2026-07-18T00:00:00.000Z" }],
  });
}

afterEach(cleanup);
beforeEach(() => {
  setLanguages(["ja-JP"]);
  server.use(userSavedRouteHandler);
});

async function openRoute(routeId: string, search: Readonly<{ hl?: "ja" | "zh" | "en" }> = {}) {
  const router = getRouter();
  router.options.context.queryClient.setDefaultOptions({ queries: { retry: false } });
  await router.navigate({ to: "/routes/$routeId", params: { routeId }, search });
  render(<RouterProvider router={router} />);
  return router;
}

describe("/routes/$routeId prefetch", () => {
  it("fetches only the requested route and prefetches its itinerary without listing all saved routes", async () => {
    const listCalled = vi.fn();
    server.use(http.get(USER_SAVED_ROUTES_URL, () => { listCalled(); return new Response(null, { status: 500 }); }));
    const router = await openRoute(SAVED_ROUTE_ID);
    await screen.findByRole("heading", { level: 1 });
    expect(listCalled).not.toHaveBeenCalled();
    const cachedRoute = router.options.context.queryClient.getQueryData(getSavedRouteOptions(SAVED_ROUTE_ID).queryKey);
    expect(cachedRoute?.id).toBe(SAVED_ROUTE_ID);
    const cachedItinerary = router.options.context.queryClient.getQueryData(planItineraryOptions(["p1", "p2", "p3"]).queryKey);
    expect(cachedItinerary?.point_count).toBeGreaterThan(0);
  });

  it("parallelizes single-route and itinerary prefetch when the saved-routes list is already cached", async () => {
    const [routeStarted, releaseRoute, itineraryStarted, releaseItinerary] = [makeDeferred(), makeDeferred(), makeDeferred(), makeDeferred()];
    server.use(
      http.get(USER_SAVED_ROUTE_URL, async () => {
        routeStarted.resolve();
        await releaseRoute.promise;
        return HttpResponse.json({ id: SAVED_ROUTE_ID, title: "Suga Shrine loop", point_ids: ["p1", "p2", "p3"], status: "saved", saved_at: null, updated_at: "2026-07-18T00:00:00.000Z" });
      }),
      http.post(ROUTE_PLANNING_URL, async () => {
        itineraryStarted.resolve();
        await releaseItinerary.promise;
        return HttpResponse.json(plannedItineraryFixture);
      }),
    );
    const router = getRouter();
    router.options.context.queryClient.setDefaultOptions({ queries: { retry: false } });
    seedSavedRouteList(router, ["p1", "p2", "p3"]);
    const nav = router.navigate({ to: "/routes/$routeId", params: { routeId: SAVED_ROUTE_ID }, search: {} });
    await Promise.all([routeStarted.promise, itineraryStarted.promise]);
    releaseRoute.resolve();
    releaseItinerary.resolve();
    await nav;
    render(<RouterProvider router={router} />);
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("Suga Shrine loop");
    expect(router.options.context.queryClient.getQueryData(planItineraryOptions(["p1", "p2", "p3"]).queryKey)?.point_count).toBeGreaterThan(0);
  });

  it("prefetches the fresh itinerary when cached saved-route point_ids are stale", async () => {
    server.use(routePlanningItineraryWithOrder(["p1", "p2", "p3"]));
    const router = getRouter();
    router.options.context.queryClient.setDefaultOptions({ queries: { retry: false } });
    seedSavedRouteList(router, ["p-stale"]);
    await router.navigate({ to: "/routes/$routeId", params: { routeId: SAVED_ROUTE_ID }, search: {} });
    render(<RouterProvider router={router} />);
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("Suga Shrine loop");
    expect(router.options.context.queryClient.getQueryData(planItineraryOptions(["p1", "p2", "p3"]).queryKey)?.point_count).toBe(3);
  });
});

describe("/routes/$routeId loader", () => {

  it("renders the matched route's title in the hero", async () => {
    await openRoute(SAVED_ROUTE_ID);
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("Suga Shrine loop");
  });

  it("renders the 完走 badge for a completed route", async () => {
    await openRoute(COMPLETED_ROUTE_ID);
    expect(await screen.findByText(/完走/)).toBeTruthy();
  });

  it("renders the empty state for a route with zero points", async () => {
    await openRoute(EMPTY_ROUTE_ID);
    expect(await screen.findByText("このルートにはまだ地点がありません")).toBeTruthy();
  });

  it("returns the branded 404 for an unknown route id", async () => {
    await openRoute("99999999-9999-4999-8999-999999999999");
    expect(await screen.findByRole("heading", { name: "404" })).toBeTruthy();
  });

  it("returns the branded 404 for a malformed non-uuid route id without calling the server", async () => {
    const singleRouteCalled = vi.fn();
    server.use(http.get(USER_SAVED_ROUTE_URL, () => { singleRouteCalled(); return new Response(null, { status: 500 }); }));
    await openRoute("not-a-uuid");
    expect(await screen.findByRole("heading", { name: "404" })).toBeTruthy();
    expect(singleRouteCalled).not.toHaveBeenCalled();
  });

  it("returns the branded 404 when the route belongs to another user", async () => {
    server.use(userSavedRouteNotOwnedHandler);
    await openRoute(SAVED_ROUTE_ID);
    expect(await screen.findByRole("heading", { name: "404" })).toBeTruthy();
  });
});

describe("liveRouteDetailPort (wire read port)", () => {
  it("reads owned routes and plans the itinerary over the wire", async () => {
    server.use(userSavedRoutesHandler, routePlanningItineraryHandler);
    const saved = await liveRouteDetailPort.listOwned();
    expect(saved.saved_routes.map((route) => route.id)).toContain(SAVED_ROUTE_ID);
    const itinerary = await liveRouteDetailPort.planItinerary(["p1"]);
    expect(itinerary.point_count).toBeGreaterThan(0);
  });
});

describe("/routes/$routeId error state", () => {
  it("renders the branded error screen when the users service is unreachable", async () => {
    server.use(userSavedRouteOutageHandler);
    await openRoute(SAVED_ROUTE_ID);
    expect(await screen.findByText("エラーが発生しました")).toBeTruthy();
    expect(screen.getByRole("link", { name: "ホームに戻る" }).getAttribute("href")).toBe("/");
  });

  it("localizes the error screen and never leaks technical text", async () => {
    server.use(userSavedRouteOutageHandler);
    await openRoute(SAVED_ROUTE_ID, { hl: "zh" });
    expect(await screen.findByText("出错了")).toBeTruthy();
    expect(screen.queryByText(/users unavailable/)).toBeNull();
  });

  it("recovers via the try-again button once the service is back", async () => {
    server.use(userSavedRouteOutageHandler);
    await openRoute(SAVED_ROUTE_ID);
    await screen.findByRole("button", { name: "もう一度試す" });
    server.use(userSavedRouteHandler);
    fireEvent.click(screen.getByRole("button", { name: "もう一度試す" }));
    expect(await screen.findByText("Suga Shrine loop")).toBeTruthy();
  });
});
