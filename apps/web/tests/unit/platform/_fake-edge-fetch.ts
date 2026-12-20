import { z } from "zod";
import { CheckInOutboxBatchRequestSchema, GuestItineraryRequestSchema, SavedRoute as SavedRouteSchema, SwapStopRequestSchema, type SavedRoute } from "@animichi/contract";
import type { MemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";

const ClaimSchema = z.object({ deviceId: z.string() }).strict();
const RecognizeSchema = z.object({ screenshotCount: z.number().int().min(1).max(50) }).strict();
const SaveRouteBodySchema = z.object({ title: z.string(), point_ids: z.array(z.string()) }).strict();
const SAVED_ROUTES = "/v1/users/saved-routes";
const ROUTE_UUID = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

/** A hermetic HTTP surface that drives the memory workbench through the real
 * edge-http adapter paths and SSE framing. */
export function createFakeEdgeFetch(memory: MemoryWorkbenchGateway): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  const routes: SavedRoute[] = [];
  const byKey = new Map<string, SavedRoute>();
  return (input, init) => Promise.resolve(new Request(input, init)).then((request) => handleRequest(request, memory, { routes, byKey }));
}

interface State {
  readonly routes: SavedRoute[];
  readonly byKey: Map<string, SavedRoute>;
}

const GEN_ROUTE_HANDLERS: Readonly<Record<string, (request: Request, memory: MemoryWorkbenchGateway) => Promise<Response>>> = {
  "POST /v1/v2/itinerary/plan": plan,
  "POST /v1/v2/itinerary/swap": swap,
  "POST /v1/v2/screenshots/recognize": recognize,
  "POST /v1/v2/check-in-outbox/sync": syncOutbox,
  "GET /v1/v2/auth/status": (_, memory) => memory.readAuthStatus().then((status) => Response.json(status)),
  "POST /v1/v2/guest/claim": claim,
};

async function handleRequest(request: Request, memory: MemoryWorkbenchGateway, state: State): Promise<Response> {
  const path = new URL(request.url).pathname;
  const handler = GEN_ROUTE_HANDLERS[`${request.method} ${path}`];
  if (handler !== undefined) return handler(request, memory);
  if (path.startsWith(SAVED_ROUTES)) return savedRoutes(request, path, state);
  if (path.startsWith("/v1/v2/sessions/")) return sessionRoute(request, path, memory);
  return Promise.resolve(Response.json({ error: { code: "not_found" } }, { status: 404 }));
}

async function plan(request: Request, memory: MemoryWorkbenchGateway): Promise<Response> {
  const input = GuestItineraryRequestSchema.parse(await request.json());
  return Response.json(await memory.planGuestItinerary(input));
}

async function swap(request: Request, memory: MemoryWorkbenchGateway): Promise<Response> {
  const input = SwapStopRequestSchema.parse(await request.json());
  return Response.json(await memory.swapStop(input));
}

async function recognize(request: Request, memory: MemoryWorkbenchGateway): Promise<Response> {
  const input = RecognizeSchema.parse(await request.json());
  const images = Array.from({ length: input.screenshotCount }, () => new Blob(["shot"]));
  return Response.json(await memory.recognizeScreenshots(images));
}

async function syncOutbox(request: Request, memory: MemoryWorkbenchGateway): Promise<Response> {
  await memory.syncCheckInOutbox(CheckInOutboxBatchRequestSchema.parse(await request.json()));
  return new Response(null, { status: 204 });
}

async function claim(request: Request, memory: MemoryWorkbenchGateway): Promise<Response> {
  const input = ClaimSchema.parse(await request.json());
  await memory.claimGuestDraft(input.deviceId);
  return new Response(null, { status: 204 });
}

async function savedRoutes(request: Request, path: string, state: State): Promise<Response> {
  if (request.method === "POST" && path === SAVED_ROUTES) return saveRoute(request, state);
  if (request.method === "GET" && path === SAVED_ROUTES) return Promise.resolve(Response.json({ saved_routes: state.routes }));
  if (request.method === "DELETE" && path.startsWith(`${SAVED_ROUTES}/`)) return deleteRoute(path, state);
  return Promise.resolve(Response.json({ error: { code: "not_found" } }, { status: 404 }));
}

async function saveRoute(request: Request, state: State): Promise<Response> {
  const body = SaveRouteBodySchema.parse(await request.json());
  const key = request.headers.get("Idempotency-Key") ?? body.title;
  const existing = state.byKey.get(key);
  if (existing !== undefined) return Response.json(existing);
  const route = SavedRouteSchema.parse({
    id: ROUTE_UUID(state.routes.length + 1), title: body.title, point_ids: body.point_ids,
    status: "saved", saved_at: null, updated_at: "2026-12-20T00:00:00.000Z",
  });
  state.routes.push(route);
  state.byKey.set(key, route);
  return Response.json(route);
}

function deleteRoute(path: string, state: State): Promise<Response> {
  const id = decodeURIComponent(path.slice(`${SAVED_ROUTES}/`.length));
  const index = state.routes.findIndex((route) => route.id === id);
  if (index >= 0) state.routes.splice(index, 1);
  return Promise.resolve(Response.json({ deleted: true }));
}

async function sessionRoute(request: Request, path: string, memory: MemoryWorkbenchGateway): Promise<Response> {
  const [, , , , sessionId, suffix] = path.split("/");
  if (sessionId === undefined) return Response.json({ error: { code: "not_found" } }, { status: 404 });
  if (suffix === "messages" && request.method === "POST") {
    const body = z.object({ text: z.string() }).parse(await request.json());
    const transport = await memory.openSessionStream(sessionId);
    transport.send(body.text);
    return new Response(null, { status: 204 });
  }
  if (suffix === "stream" && request.method === "GET") return streamResponse(sessionId, memory);
  return Promise.resolve(Response.json({ error: { code: "not_found" } }, { status: 404 }));
}

async function streamResponse(sessionId: string, memory: MemoryWorkbenchGateway): Promise<Response> {
  const transport = await memory.openSessionStream(sessionId);
  const parts = [];
  for await (const part of transport.parts) parts.push(part);
  const text = parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join("");
  return new Response(text, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}
