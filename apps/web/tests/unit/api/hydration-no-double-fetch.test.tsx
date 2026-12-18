/**
 * @vitest-environment jsdom
 */
import { QueryClient, QueryClientProvider, dehydrate, hydrate } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import type { JsonBodyType } from "msw";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ListSavedRoutesResult } from "@animichi/contract";
import { users } from "../../../src/api/orpc";
import { makeQueryClient } from "../../../src/api/query-client";
import { useMyRoutes } from "../../../src/features/my-routes/hooks";
import { server } from "../../msw/node";
import { draftRoute, USERS_SAVED_ROUTES_URL } from "../../msw/users";

/**
 * Unit leg for the hydration handoff: the SSR request cache is isolated per
 * request (`makeQueryClient`), and a dehydrated cache hydrates the client
 * instead of refetching. The test replays React Query's `dehydrate`/`hydrate`
 * by hand, the calls `setupRouterSsrQueryIntegration` makes between the server render
 * and the browser's first render; it does not run the router itself. The
 * counting handler proves the fetch count: zero after hydration, one for a cold
 * client.
 *
 * The suite pins a deterministic fixed clock (issue #1009 review) so the
 * hydration handoff never depends on wall-clock time.
 */

const FIXED_NOW = 1_750_000_000_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FIXED_NOW);
});

afterEach(() => {
  vi.useRealTimers();
  server.resetHandlers();
});

function countingSavedRoutesHandler(counter: { readonly calls: () => void }): ReturnType<typeof http.get> {
  return http.get(USERS_SAVED_ROUTES_URL, () => {
    counter.calls();
    return HttpResponse.json(ListSavedRoutesResult.parse({ saved_routes: [draftRoute] }) as JsonBodyType);
  });
}

function renderSavedRoutes(client: QueryClient): void {
  render(
    <QueryClientProvider client={client}>
      <SavedRoutesValue />
    </QueryClientProvider>,
  );
}

function SavedRoutesValue() {
  const state = useMyRoutes();
  return <p>{state.routes[0]?.title ?? "no route"}</p>;
}

describe("useMyRoutes over a hand-dehydrated cache", () => {
  it("reads the hydrated saved-route entry without a network call", async () => {
    let fetchCount = 0;
    server.use(countingSavedRoutesHandler({ calls: () => { fetchCount += 1; } }));
    const serverClient = makeQueryClient();
    serverClient.setQueryData(users().listSavedRoutes.queryKey(), { saved_routes: [draftRoute] });
    const dehydrated = dehydrate(serverClient);
    const client = makeQueryClient();
    hydrate(client, dehydrated);
    renderSavedRoutes(client);
    expect(await screen.findByText("Uji × Euphonium")).toBeTruthy();
    expect(fetchCount).toBe(0);
  });

  it("reads the saved-route list once from the network on a cold client", async () => {
    let fetchCount = 0;
    server.use(countingSavedRoutesHandler({ calls: () => { fetchCount += 1; } }));
    renderSavedRoutes(makeQueryClient());
    expect(await screen.findByText("Uji × Euphonium")).toBeTruthy();
    expect(fetchCount).toBe(1);
  });
});
