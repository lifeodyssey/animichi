/**
 * @vitest-environment jsdom
 *
 * SUT: `src/routes/walk/$id.tsx` — the composition root's own glue: the
 * browser dependency seams are real factories that wire the edge workbench,
 * the IndexedDB guest store, the canvas share adapter and the browser
 * connectivity/object-URL seams; the route component mounts the field walk
 * under a real router context with the `$id` param.
 */

import { cleanup, render, screen } from "@testing-library/react";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Route as WalkRouteFile } from "../../../src/routes/walk/$id";
import { browserConnectivity, browserObjectUrls } from "../../../src/components/field-walk/lib/walk-deps";
import { flushAsync } from "./walk-fixtures";
import { act } from "@testing-library/react";
import { server } from "../../msw/node";
import { usersSavedRoutesEmptyHandler } from "../../msw/users";

afterEach(cleanup);

async function mountWalkRoute(): Promise<void> {
  const rootRoute = createRootRoute();
  const walkRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/walk/$id",
    component: WalkRouteFile.options.component as () => React.JSX.Element,
  });
  const router = createRouter({ routeTree: rootRoute.addChildren([walkRoute]), history: createMemoryHistory({ initialEntries: ["/walk/test-route"] }) });
  await act(async () => {
    render(<RouterProvider router={router} />);
    await flushAsync();
  });
}

describe("/walk/$id route composition", () => {
  it("mounts the field walk surface through the real route component", async () => {
    /* The composition wires the live saved-route read: it must never leave
     * the lane unstubbed — an empty owned list is this walker's answer. */
    server.use(usersSavedRoutesEmptyHandler);
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:jsdom-photo");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    await mountWalkRoute();
    /* jsdom's navigator.languages is en-US, so the route's LocaleProvider
     * adopts English — the wiring proof IS the localized copy. */
    expect(screen.getByText("Pilgrimage walk")).toBeTruthy();
    expect(screen.getByText(/visited$/u)).toBeTruthy();
  });
});

describe("browser dependency seams", () => {
  it("connectivity subscribes and unsubscribes listeners without throwing", () => {
    const connectivity = browserConnectivity();
    expect(connectivity.online()).toBe(true);
    const listener = vi.fn();
    const unsubscribe = connectivity.subscribe(listener);
    window.dispatchEvent(new Event("offline"));
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    window.dispatchEvent(new Event("online"));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("connectivity reads online when the navigator seam is absent (SSR posture)", () => {
    vi.stubGlobal("navigator", undefined);
    expect(browserConnectivity().online()).toBe(true);
    vi.unstubAllGlobals();
  });

  it("subscribe is a no-op pair when the window seam is absent (SSR posture)", () => {
    vi.stubGlobal("window", undefined);
    const connectivity = browserConnectivity();
    const unsubscribe = connectivity.subscribe(() => undefined);
    expect(typeof unsubscribe).toBe("function");
    unsubscribe();
    vi.unstubAllGlobals();
  });

  it("online answers true when the navigator exposes no onLine fact", () => {
    vi.stubGlobal("navigator", { userAgent: "ssr-host" });
    expect(browserConnectivity().online()).toBe(true);
    vi.unstubAllGlobals();
  });

  it("object URLs delegate to the platform URL implementation", () => {
    const create = vi.spyOn(URL, "createObjectURL").mockImplementation(() => "blob:seam-photo");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const seam = browserObjectUrls();
    const url = seam.create(new Blob(["photo"]));
    expect(url).toBe("blob:seam-photo");
    seam.revoke(url);
    expect(create).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith("blob:seam-photo");
  });
});
