/**
 * @vitest-environment node
 *
 * SUT: `/walk/$id` under SSR — the real node posture where
 * `globalThis.location` is UNDEFINED (the Cloudflare Worker has no location
 * object). Regression guard for the r10 finding: the warm path derives from
 * the route param, so a server render of any walk produces real markup
 * instead of falling into the router's client-rendering error template.
 * Differential: reading `globalThis.location.pathname` during render flips
 * the output into that exact error template here.
 */

import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { Route as WalkRouteFile } from "../../../src/routes/walk/$id";

async function renderWalkSsr(): Promise<string> {
  const rootRoute = createRootRoute();
  const walkRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/walk/$id",
    component: WalkRouteFile.options.component as () => React.JSX.Element,
  });
  const router = createRouter({ routeTree: rootRoute.addChildren([walkRoute]), history: createMemoryHistory({ initialEntries: ["/walk/ssr-route"] }) });
  await router.load();
  return renderToString(<RouterProvider router={router} />);
}

describe("/walk/$id server render", () => {
  it("renders real markup without touching globalThis.location", async () => {
    expect(globalThis.location).toBeUndefined();
    const html = await renderWalkSsr();
    expect(html.length).toBeGreaterThan(0);
    expect(html).not.toContain("Switched to client rendering");
  });
});
