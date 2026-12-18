import {
  ListSavedRoutesResult,
  SaveSavedRouteInput,
  SavedRoute,
  type SavedRoute as SavedRouteType,
  type SavedRouteStatus,
} from "@animichi/contract";
import { http, HttpResponse } from "msw";
import type { JsonBodyType } from "msw";
import { mockSavedRoutes } from "./data";
import { jsonError, jsonHeaders } from "./http";

interface UserState {
  routes: SavedRouteType[];
}

interface SaveRouteData {
  readonly id?: string | undefined;
  readonly title: string;
  readonly point_ids: readonly string[];
  readonly status: SavedRouteStatus;
}

const SAVED_ROUTE_CREATED_AT = "2026-10-04T09:00:00.000Z";
const DEFAULT_ROUTE_ID = "44444444-4444-4444-8444-444444444444";

function copyRoute(route: SavedRouteType): SavedRouteType {
  return { ...route, point_ids: [...route.point_ids] };
}

function appendRoute(state: UserState, route: SavedRouteType): void {
  state.routes = [route, ...state.routes.filter((existing) => existing.id !== route.id)];
}

function buildRoute(input: SaveRouteData): SavedRouteType {
  return SavedRoute.parse({
    id: input.id ?? DEFAULT_ROUTE_ID, title: input.title, point_ids: input.point_ids, status: input.status,
    saved_at: input.status === "draft" ? null : SAVED_ROUTE_CREATED_AT, updated_at: SAVED_ROUTE_CREATED_AT,
  });
}

function listRoutesHandler(state: UserState): () => HttpResponse<JsonBodyType> {
  return (): HttpResponse<JsonBodyType> => HttpResponse.json(ListSavedRoutesResult.parse({ saved_routes: state.routes }), { headers: jsonHeaders });
}

function saveRouteHandler(state: UserState) {
  return async ({ request }: { request: Request }): Promise<HttpResponse<JsonBodyType>> => {
    const input = SaveSavedRouteInput.safeParse(await request.json().catch(() => ({})));
    if (!input.success) return jsonError(400, "BAD_REQUEST", "invalid saved route request");
    const route = buildRoute(input.data);
    appendRoute(state, route);
    return HttpResponse.json(route, { headers: jsonHeaders });
  };
}

function deleteRouteHandler(state: UserState) {
  return ({ params }: { params: { routeId?: string | readonly string[] } }): HttpResponse<JsonBodyType> => {
    const id = String(params.routeId);
    if (!state.routes.some((route) => route.id === id)) return jsonError(404, "NOT_FOUND", "saved route not found");
    state.routes = state.routes.filter((route) => route.id !== id);
    return HttpResponse.json({ deleted: true }, { headers: jsonHeaders });
  };
}

/** Saved-route CRUD backed by in-memory state per worker. */
export function userHandlers(origin: string) {
  const state: UserState = { routes: mockSavedRoutes.map(copyRoute) };
  return [
    http.get(`${origin}/v1/users/saved-routes`, listRoutesHandler(state)),
    http.post(`${origin}/v1/users/saved-routes`, saveRouteHandler(state)),
    http.delete(`${origin}/v1/users/saved-routes/:routeId`, deleteRouteHandler(state)),
  ];
}
