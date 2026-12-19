import {
  IDEMPOTENCY_KEY_HEADER,
  ListSavedRoutesResult,
  SaveSavedRouteInput,
  SavedRoute,
  type SavedRoute as SavedRouteType,
} from "@animichi/contract";
import type { z } from "zod";
import { http, HttpResponse } from "msw";
import type { JsonBodyType } from "msw";
import { isMockAuthorizedRequest } from "./auth-source";
import {
  deleteMockSavedRoute,
  insertMockSavedRoute,
  listMockSavedRoutes,
  updateMockSavedRoute,
} from "./saved-route-store";
import { jsonError, jsonHeaders, jsonUnauthorized } from "./http";

type SaveRouteInput = z.infer<typeof SaveSavedRouteInput>;

const SAVED_ROUTE_CREATED_AT = "2026-10-04T09:00:00.000Z";

function buildRoute(input: SaveRouteInput, id: string): SavedRouteType {
  return SavedRoute.parse({
    id, title: input.title, point_ids: input.point_ids, status: input.status,
    saved_at: input.status === "draft" ? null : SAVED_ROUTE_CREATED_AT, updated_at: SAVED_ROUTE_CREATED_AT,
  });
}

function createFingerprint(input: SaveRouteInput): string {
  return JSON.stringify({ title: input.title, point_ids: input.point_ids, status: input.status });
}

function unauthorizedFor(request: Request): HttpResponse<JsonBodyType> | undefined {
  return isMockAuthorizedRequest(request) ? undefined : jsonUnauthorized();
}

function listRoutes({ request }: { request: Request }): HttpResponse<JsonBodyType> {
  const refused = unauthorizedFor(request);
  if (refused !== undefined) return refused;
  return HttpResponse.json(ListSavedRoutesResult.parse({ saved_routes: listMockSavedRoutes() }), { headers: jsonHeaders });
}

function saveNewRoute(input: SaveRouteInput, key: string | undefined): HttpResponse<JsonBodyType> {
  const route = buildRoute(input, globalThis.crypto.randomUUID());
  const saved = insertMockSavedRoute(route, { key, fingerprint: createFingerprint(input) });
  if (saved === "conflict") return jsonError(409, "IDEMPOTENCY_CONFLICT", "Idempotency-Key was already used with a different payload");
  return HttpResponse.json(saved, { headers: jsonHeaders });
}

function saveExplicitRoute(input: SaveRouteInput & { readonly id: string }): HttpResponse<JsonBodyType> {
  const updated = updateMockSavedRoute(buildRoute(input, input.id));
  if (updated === undefined) return jsonError(404, "SAVED_ROUTE_NOT_FOUND", "saved route not found");
  return HttpResponse.json(updated, { headers: jsonHeaders });
}

async function parseSaveInput(request: Request): Promise<SaveRouteInput | HttpResponse<JsonBodyType>> {
  const input = SaveSavedRouteInput.safeParse(await request.json().catch(() => ({})));
  return input.success ? input.data : jsonError(400, "BAD_REQUEST", "invalid saved route request");
}

async function handleSaveRoute(request: Request): Promise<HttpResponse<JsonBodyType>> {
  const refused = unauthorizedFor(request);
  if (refused !== undefined) return refused;
  const parsed = await parseSaveInput(request);
  if (parsed instanceof HttpResponse) return parsed;
  return parsed.id === undefined ? saveNewRoute(parsed, request.headers.get(IDEMPOTENCY_KEY_HEADER) ?? undefined) : saveExplicitRoute({ ...parsed, id: parsed.id });
}

function saveRouteHandler() {
  return ({ request }: { request: Request }): Promise<HttpResponse<JsonBodyType>> => handleSaveRoute(request);
}

function getSavedRouteResponse() {
  return ({ request, params }: { request: Request; params: { routeId?: string | readonly string[] } }): HttpResponse<JsonBodyType> => {
    const refused = unauthorizedFor(request);
    if (refused !== undefined) return refused;
    const match = listMockSavedRoutes().find((route) => route.id === String(params.routeId));
    if (match === undefined) return jsonError(404, "SAVED_ROUTE_NOT_FOUND", "saved route not found");
    return HttpResponse.json(SavedRoute.parse(match), { headers: jsonHeaders });
  };
}

function deleteRouteHandler() {
  return ({ request, params }: { request: Request; params: { routeId?: string | readonly string[] } }): HttpResponse<JsonBodyType> => {
    const refused = unauthorizedFor(request);
    if (refused !== undefined) return refused;
    if (!deleteMockSavedRoute(String(params.routeId))) return jsonError(404, "SAVED_ROUTE_NOT_FOUND", "saved route not found");
    return HttpResponse.json({ deleted: true }, { headers: jsonHeaders });
  };
}

/** Saved-route CRUD backed by tab-scoped state shared across mock documents. */
export function userHandlers(origin: string) {
  return [
    http.get(`${origin}/v1/users/saved-routes`, listRoutes),
    http.get(`${origin}/v1/users/saved-routes/:routeId`, getSavedRouteResponse()),
    http.post(`${origin}/v1/users/saved-routes`, saveRouteHandler()),
    http.delete(`${origin}/v1/users/saved-routes/:routeId`, deleteRouteHandler()),
  ];
}
