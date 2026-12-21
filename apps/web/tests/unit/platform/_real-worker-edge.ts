import {
  DeleteSavedRouteResult,
  ListSavedRoutesResult,
  SaveSavedRouteInput,
  SavedRoute,
  type ItineraryDraftPart,
} from "@animichi/contract";
import { MemoryV2CheckInStore, type V2CheckInFailure } from "../../../../../workers/api/src/v2/check-in-store.ts";
import { MemoryV2GuestClaimStore } from "../../../../../workers/api/src/v2/guest-claim-store.ts";
import { MemoryV2SessionStore } from "../../../../../workers/api/src/v2/session-store.ts";
import { EMPTY_SCREENSHOT_RECOGNIZER, type V2ScreenshotRecognizer } from "../../../../../workers/api/src/v2/screenshot-recognizer.ts";
import { handleV2Request, type V2SurfaceDeps } from "../../../../../workers/api/src/v2/surface.ts";
import { TEST_DRAFT } from "./fixtures";

const NOW = "2026-12-20T00:00:00.000Z";
const KNOWN_IDS: Readonly<Record<string, true>> = { a: true, b: true };

export interface SavedRouteBody {
  readonly title: string;
  readonly point_ids: string[];
}

export interface RealWorkerEdgeOptions {
  readonly draft?: ItineraryDraftPart;
  readonly recognizer?: V2ScreenshotRecognizer;
  readonly failCheckIn?: V2CheckInFailure;
  readonly catalogStatus?: number;
}

export interface RealWorkerEdge {
  readonly fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  readonly sessions: MemoryV2SessionStore;
  readonly checkIns: MemoryV2CheckInStore;
  readonly savedRouteBodies: SavedRouteBody[];
}

/** Route the real edge-http adapter into the real workers/api v2 HTTP routes. */
export function createRealWorkerEdge(options: RealWorkerEdgeOptions = {}): RealWorkerEdge {
  const sessions = new MemoryV2SessionStore();
  const checkIns = new MemoryV2CheckInStore({ fail: options.failCheckIn });
  const claims = new MemoryV2GuestClaimStore();
  const savedRouteBodies: SavedRouteBody[] = [];
  const savedRoutes = savedRouteStore(savedRouteBodies);
  const users = { fetch: (request: Request) => savedRoutes.handle(request) };
  const catalog = { fetch: (request: Request) => catalogAnswer(request, options) };
  const deps: V2SurfaceDeps = {
    env: { CATALOG: catalog },
    sessions,
    checkIns,
    claims,
    screenshots: options.recognizer ?? EMPTY_SCREENSHOT_RECOGNIZER,
    authenticate: () => Promise.resolve({ ok: true, userId: "u1", userType: "human" }),
  };
  return {
    fetchImpl: async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      return path.startsWith("/v1/v2/") ? await handleV2Request(request, deps) : await users.fetch(request);
    },
    sessions,
    checkIns,
    savedRouteBodies,
  };
}

async function catalogAnswer(request: Request, options: RealWorkerEdgeOptions): Promise<Response> {
  if (options.catalogStatus !== undefined) return Response.json({ error: "invalid_input" }, { status: options.catalogStatus });
  const body = await request.json() as { pointIds?: unknown };
  const pointIds = Array.isArray(body.pointIds) ? body.pointIds.filter((id): id is string => typeof id === "string") : [];
  const missing = pointIds.filter((id) => KNOWN_IDS[id] !== true);
  if (missing.length > 0) {
    return Response.json({ error: "invalid_input", retryable: false, missingPointIds: missing }, { status: 422 });
  }
  return Response.json(options.draft ?? TEST_DRAFT);
}

function savedRouteStore(bodies: SavedRouteBody[]) {
  const routes: SavedRoute[] = [];
  const byKey = new Map<string, SavedRoute>();
  const handle = (request: Request): Promise<Response> => routeSavedRequest(request, routes, byKey, bodies);
  return { handle };
}

async function routeSavedRequest(
  request: Request,
  routes: SavedRoute[],
  byKey: Map<string, SavedRoute>,
  bodies: SavedRouteBody[],
): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path !== "/v1/users/saved-routes") return deleteSavedRoute(request, path, routes);
  if (request.method === "GET") return Response.json(ListSavedRoutesResult.parse({ saved_routes: routes }));
  if (request.method !== "POST") return Response.json({ error: { code: "not_found" } }, { status: 404 });
  return saveSavedRoute(request, routes, byKey, bodies);
}

async function saveSavedRoute(
  request: Request,
  routes: SavedRoute[],
  byKey: Map<string, SavedRoute>,
  bodies: SavedRouteBody[],
): Promise<Response> {
  const input = SaveSavedRouteInput.parse(await request.json());
  bodies.push({ title: input.title, point_ids: [...input.point_ids] });
  const key = request.headers.get("Idempotency-Key") ?? input.title;
  const existing = byKey.get(key);
  if (existing !== undefined) return Response.json(existing);
  const saved = SavedRoute.parse({
    id: `00000000-0000-4000-8000-${String(routes.length + 1).padStart(12, "0")}`,
    title: input.title,
    point_ids: input.point_ids,
    status: input.status,
    saved_at: null,
    updated_at: NOW,
  });
  routes.push(saved);
  byKey.set(key, saved);
  return Response.json(saved);
}

function deleteSavedRoute(request: Request, path: string, routes: SavedRoute[]): Promise<Response> {
  if (request.method !== "DELETE") return Promise.resolve(Response.json({ error: { code: "not_found" } }, { status: 404 }));
  const id = decodeURIComponent(path.slice("/v1/users/saved-routes/".length));
  const index = routes.findIndex((route) => route.id === id);
  if (index >= 0) routes.splice(index, 1);
  return Promise.resolve(Response.json(DeleteSavedRouteResult.parse({ deleted: true })));
}
