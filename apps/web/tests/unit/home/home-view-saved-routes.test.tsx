/**
 * @vitest-environment jsdom
 *
 * SUT: `HomeView` — whether `/` builds the saved-route read at all. Only a
 * signed-in visitor may get one. A `pending` or anonymous `/` must not: a
 * disabled `useQuery` still creates its cache entry, `routerWithQueryClient`
 * subscribes to every `added` entry during the server pass, and the
 * `@tanstack/router-core` this app installs has no `serverSsr.isDehydrated` —
 * so an entry created there fails every server render of `/`.
 */
import type { QueryClient } from "@tanstack/react-query";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthStatus } from "../../../src/lib/auth/session";
import { server } from "../../msw/node";
import { popularEmptyHandler } from "../../msw/popular";
import { savedRoute, usersSavedRoutesAllStagesHandler } from "../../msw/users";
import { setLanguages } from "../_i18n";
import { renderHome } from "./_render";

let mockStatus: AuthStatus = "pending";
vi.mock("../../../src/lib/auth/session", () => ({ useAuthStatus: () => mockStatus }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

const { HomeView } = await import("../../../src/routes/index");

/** oRPC keys a users procedure by its own path: `[["users","listSavedRoutes"], …]`. */
function savedRouteReads(client: QueryClient) {
  return client.getQueryCache().findAll({
    predicate: (query) => JSON.stringify(query.queryKey).includes("listSavedRoutes"),
  });
}

beforeEach(() => {
  setLanguages(["ja-JP"]);
  server.use(popularEmptyHandler, usersSavedRoutesAllStagesHandler);
});
afterEach(cleanup);

describe("the saved-route read HomeView builds", () => {
  it("is absent while the auth probe is still pending", () => {
    mockStatus = "pending";
    const { client } = renderHome(<HomeView />);
    expect(savedRouteReads(client)).toEqual([]);
  });

  it("is absent for an anonymous visitor", () => {
    mockStatus = "anonymous";
    const { client } = renderHome(<HomeView />);
    expect(savedRouteReads(client)).toEqual([]);
  });

  it("is the one read a signed-in visitor's list renders from", async () => {
    mockStatus = "authenticated";
    const { client } = renderHome(<HomeView />);
    expect(await screen.findByText(savedRoute.title)).toBeTruthy();
    expect(savedRouteReads(client)).toHaveLength(1);
  });
});
