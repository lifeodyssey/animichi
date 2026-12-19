import { http, HttpResponse } from "msw";
import type { HttpHandler, JsonBodyType } from "msw";
import { ListSavedRoutesResult, SavedRoute as SavedRouteSchema, type SavedRoute } from "@animichi/contract";
import { orpcErrorResponse } from "./contract-handler";
import { TEST_ORIGIN } from "./fixtures";

/**
 * Contract-typed MSW swimlane for `users.listSavedRoutes` and `users.getSavedRoute` (GET).
 * Every body is `parse()`d with the contract output schema, so a malformed fixture fails
 * the request instead of leaking a wrong shape.
 */
export const USER_SAVED_ROUTES_URL = `${TEST_ORIGIN}/v1/users/saved-routes`;
export const USER_SAVED_ROUTE_URL = `${USER_SAVED_ROUTES_URL}/:id`;

/** A saved route with three points (the shell renders skeleton itinerary slots). */
export const SAVED_ROUTE_ID = "11111111-1111-4111-8111-111111111111";
/** A saved route with zero points (renders the empty state). */
export const EMPTY_ROUTE_ID = "22222222-2222-4222-8222-222222222222";
/** A completed saved route (renders the 完走 hero badge). */
export const COMPLETED_ROUTE_ID = "33333333-3333-4333-8333-333333333333";

const savedRoutesFixture: readonly SavedRoute[] = [
  {
    id: SAVED_ROUTE_ID,
    title: "Suga Shrine loop",
    point_ids: ["p1", "p2", "p3"],
    status: "saved",
    saved_at: "2026-07-18T00:00:00.000Z",
    updated_at: "2026-07-18T00:00:00.000Z",
  },
  {
    id: EMPTY_ROUTE_ID,
    title: "Blank draft",
    point_ids: [],
    status: "saved",
    saved_at: null,
    updated_at: "2026-07-18T00:00:00.000Z",
  },
  {
    id: COMPLETED_ROUTE_ID,
    title: "Hida Furukawa walk",
    point_ids: ["p4", "p5"],
    status: "completed",
    saved_at: "2026-07-10T00:00:00.000Z",
    updated_at: "2026-07-19T00:00:00.000Z",
  },
];

/** Default handler: the caller's fixture saved routes. */
export const userSavedRoutesHandler: HttpHandler = http.get(USER_SAVED_ROUTES_URL, () =>
  HttpResponse.json(ListSavedRoutesResult.parse({ saved_routes: savedRoutesFixture }) as JsonBodyType),
);

/** Single-route handler: returns the requested fixture route or 404 SAVED_ROUTE_NOT_FOUND. */
export const userSavedRouteHandler: HttpHandler = http.get(USER_SAVED_ROUTE_URL, ({ params }) => {
  const id = String(params.id);
  const match = savedRoutesFixture.find((route) => route.id === id);
  if (!match) {
    return orpcErrorResponse({ code: "SAVED_ROUTE_NOT_FOUND", status: 404, message: "No such saved route", data: { saved_route_id: id } });
  }
  return HttpResponse.json(SavedRouteSchema.parse(match) as JsonBodyType);
});

/** An always-failing handler for loader error-path tests. */
export const userSavedRoutesOutageHandler: HttpHandler = http.get(USER_SAVED_ROUTES_URL, () =>
  orpcErrorResponse({ code: "INTERNAL_SERVER_ERROR", status: 500, message: "users unavailable" }),
);

export const userSavedRouteOutageHandler: HttpHandler = http.get(USER_SAVED_ROUTE_URL, () =>
  orpcErrorResponse({ code: "INTERNAL_SERVER_ERROR", status: 500, message: "users unavailable" }),
);

/** What the gateway answers a visitor with no signed-in session: its own 401
 * envelope, not an oRPC error body. */
export const userSavedRoutesUnauthorizedHandler: HttpHandler = http.get(USER_SAVED_ROUTES_URL, () =>
  HttpResponse.json({ error: { code: "unauthorized", message: "Valid credentials required." } }, { status: 401 }),
);

export const userSavedRouteUnauthorizedHandler: HttpHandler = http.get(USER_SAVED_ROUTE_URL, () =>
  HttpResponse.json({ error: { code: "unauthorized", message: "Valid credentials required." } }, { status: 401 }),
);

/** Single-route handler returning 403 SAVED_ROUTE_NOT_OWNED for another user's route. */
export const userSavedRouteNotOwnedHandler: HttpHandler = http.get(USER_SAVED_ROUTE_URL, ({ params }) =>
  orpcErrorResponse({ code: "SAVED_ROUTE_NOT_OWNED", status: 403, message: "Route belongs to another user", data: { saved_route_id: String(params.id) } }),
);
