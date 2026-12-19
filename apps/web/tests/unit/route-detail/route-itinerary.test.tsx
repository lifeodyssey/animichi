/**
 * @vitest-environment jsdom
 */
import { RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getRouter } from "../../../src/router";
import { LOCALE_STORAGE_KEY } from "../../../src/lib/i18n/locale-storage";
import { ROUTE_PLANNING_URL } from "../../msw/fixtures";
import { server } from "../../msw/node";
import { routePlanningItineraryHandler, routePlanningItineraryOutageHandler } from "../../msw/route-planning-itinerary";
import { SAVED_ROUTE_ID, userSavedRouteHandler } from "../../msw/user-routes";
import { setLanguages } from "../_i18n";
import { makeItinerary } from "./make-route-detail";

vi.mock("../../../src/features/bubble-map/bubble-map-controller", async () => ({ attachBasemap: (await import("../chat/basemap-fixture")).attachReady }));

beforeEach(() => {
  setLanguages(["ja-JP"]);
  server.use(userSavedRouteHandler, routePlanningItineraryHandler);
});
afterEach(() => {
  cleanup();
  window.localStorage.removeItem(LOCALE_STORAGE_KEY);
});

async function openRoute(search: Readonly<{ hl?: "ja" | "zh" | "en" }> = {}) {
  const router = getRouter();
  router.options.context.queryClient.setDefaultOptions({ queries: { retry: false } });
  await router.navigate({ to: "/routes/$routeId", params: { routeId: SAVED_ROUTE_ID }, search });
  render(<RouterProvider router={router} />);
}

/** What the catalog plans for the saved route's three places. */
function planOnly(stops: readonly string[]): void {
  server.use(http.post(ROUTE_PLANNING_URL, () => HttpResponse.json(makeItinerary(stops))));
}

async function stopNames(listName: string): Promise<(string | undefined)[]> {
  const list = await screen.findByRole("list", { name: listName });
  return within(list).getAllByRole("listitem").map((stop) => stop.querySelector(".chat-itinerary__name")?.textContent);
}

/** SUT: `/routes/$routeId` with the route's plan on it. */
describe("/routes/$routeId plan", () => {
  it("draws the planned stops in order, with nothing left pending", async () => {
    await openRoute();
    expect(await stopNames("ルートのタイムライン")).toEqual(["Suga Shrine", "Kanda Shrine", "Hie Shrine"]);
    expect(screen.queryByText(/準備/u)).toBeNull();
  });

  it("counts two stops and draws two when one of the three saved places was taken down", async () => {
    planOnly(["A", "B"]);
    await openRoute();
    expect(await stopNames("ルートのタイムライン")).toEqual(["A", "B"]);
    expect(screen.getByText(/^2スポット/u)).toBeTruthy();
    await waitFor(() => { expect(document.querySelectorAll(".chat-route-pin")).toHaveLength(2); });
  });

  it("says the route has no place when every saved place was taken down", async () => {
    planOnly([]);
    await openRoute();
    expect(await screen.findByText("このルートにはまだ地点がありません")).toBeTruthy();
    expect(screen.queryByText(/スポット・/u)).toBeNull();
  });
});

describe("/routes/$routeId language", () => {
  it("speaks the ?hl= language, the plan included", async () => {
    await openRoute({ hl: "zh" });
    expect(await stopNames("路线时间轴")).toHaveLength(3);
    expect(document.documentElement.lang).toBe("zh");
  });

  it("speaks the language the visitor chose when there is no ?hl=", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh");
    await openRoute();
    expect(await stopNames("路线时间轴")).toHaveLength(3);
  });

  it("puts the error page in the visitor's language too", async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "zh");
    server.use(routePlanningItineraryOutageHandler);
    await openRoute();
    expect(await screen.findByText("出错了")).toBeTruthy();
  });

  it("renders the error page rather than 404 when the route exists but itinerary planning returns 404", async () => {
    server.use(http.post(ROUTE_PLANNING_URL, () => HttpResponse.json({ code: "NOT_FOUND", message: "missing" }, { status: 404 })));
    await openRoute();
    expect(await screen.findByText("エラーが発生しました")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "404" })).toBeNull();
  });
});
