/**
 * @vitest-environment jsdom
 */
import { RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getRouter } from "../../../src/router";
import { server } from "../../msw/node";
import { SAVED_ROUTE_ID, userSavedRoutesHandler, userSavedRoutesUnauthorizedHandler } from "../../msw/user-routes";
import { setLanguages } from "../_i18n";

afterEach(cleanup);
beforeEach(() => {
  setLanguages(["ja-JP"]);
});

async function openRoute() {
  const router = getRouter();
  router.options.context.queryClient.setDefaultOptions({ queries: { retry: false } });
  await router.navigate({ to: "/routes/$routeId", params: { routeId: SAVED_ROUTE_ID }, search: {} });
  render(<RouterProvider router={router} />);
}

/**
 * SUT: the `/routes/$routeId` loader's answer to a visitor with no signed-in
 * session. The route is its owner's, so the saved-routes read is refused (401);
 * the page asks them to sign in to see it and offers the login, not the error
 * page, and shows the route itself once the read succeeds.
 */
describe("/routes/$routeId by session", () => {
  it("asks the visitor to sign in to see the route and offers the login, not an error", async () => {
    server.use(userSavedRoutesUnauthorizedHandler);
    await openRoute();
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("ログインするとこのルートを見られます");
    expect(screen.getByRole("button", { name: "ログイン" })).toBeTruthy();
    expect(screen.queryByText("エラーが発生しました")).toBeNull();
    expect(document.title).toBe("保存済みルート | Animichi");
  });

  it("shows the route itself once the session exists", async () => {
    server.use(userSavedRoutesHandler);
    await openRoute();
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("Suga Shrine loop");
    expect(document.title).toBe("Suga Shrine loop | Animichi");
  });
});
