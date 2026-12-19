/**
 * @vitest-environment jsdom
 */
import { RouterProvider } from "@tanstack/react-router";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getSavedRouteOptions, listSavedRoutesOptions } from "../../../src/features/route-detail/hooks";
import { getRouter } from "../../../src/router";
import { routePlanningItineraryHandler, routePlanningItineraryUnauthorizedHandler } from "../../msw/route-planning-itinerary";
import { server } from "../../msw/node";
import { COMPLETED_ROUTE_ID, SAVED_ROUTE_ID, userSavedRouteHandler } from "../../msw/user-routes";
import { setLanguages } from "../_i18n";

afterEach(cleanup);
beforeEach(() => {
  setLanguages(["ja-JP"]);
  server.use(userSavedRouteHandler, routePlanningItineraryHandler);
});

/** A visitor who has read their route list and opened one route, then whose login expires. */
async function expireAfterFirstRoute() {
  const router = getRouter();
  router.options.context.queryClient.setDefaultOptions({ queries: { retry: false } });
  await router.navigate({ to: "/routes/$routeId", params: { routeId: SAVED_ROUTE_ID }, search: {} });
  render(<RouterProvider router={router} />);
  await screen.findByText("Suga Shrine loop");
  server.use(routePlanningItineraryUnauthorizedHandler);
  await act(() => router.navigate({ to: "/routes/$routeId", params: { routeId: COMPLETED_ROUTE_ID }, search: {} }));
  return router;
}

/**
 * SUT: `/routes/$routeId` when the visitor's login expires after the saved-routes
 * list was read. The list is cached, so the loader still takes them for signed in,
 * and the plan request of the next route is the one the gateway refuses (401). That
 * refusal is the sign-in page too, not the error page, and it clears what the login
 * no longer backs.
 */
describe("/routes/$routeId after the login expires", () => {
  it("asks the visitor to sign in when the plan request of a route not yet planned is refused", async () => {
    await expireAfterFirstRoute();
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("ログインするとこのルートを見られます");
    expect(screen.queryByText("エラーが発生しました")).toBeNull();
  });

  it("forgets the cached saved-route reads so a returning visitor reads them again", async () => {
    const router = await expireAfterFirstRoute();
    await screen.findByRole("button", { name: "ログイン" });
    expect(router.options.context.queryClient.getQueryData(listSavedRoutesOptions().queryKey)).toBeUndefined();
    expect(router.options.context.queryClient.getQueryData(getSavedRouteOptions(SAVED_ROUTE_ID).queryKey)).toBeUndefined();
    expect(router.options.context.queryClient.getQueryData(getSavedRouteOptions(COMPLETED_ROUTE_ID).queryKey)).toBeUndefined();
  });
});
