import test from "node:test";
import assert from "node:assert/strict";
import type { ItineraryDraftPart } from "@animichi/contract";
import { createWorkerApp, type WorkerDeps } from "../src/app.ts";
import { MemoryV2CheckInStore } from "../src/v2/check-in-store.ts";
import { MemoryV2GuestClaimStore } from "../src/v2/guest-claim-store.ts";
import { GUEST_TOKEN_HEADER } from "../src/v2/guest-token.ts";
import { MemoryV2SessionStore } from "../src/v2/session-store.ts";
import { gatewayEnv } from "./doubles/entry-env.ts";

const POINT = { id: "a", name: "Point A", bangumi_id: "b-1", screenshot_url: "a.jpg", latitude: 35, longitude: 135 };
const POINT_B = { ...POINT, id: "b", name: "Point B" };
const DRAFT: ItineraryDraftPart = {
  type: "itinerary_draft",
  draftId: "d-1",
  stops: [{
    group: { groupId: "a", anchorPointId: "a", points: [POINT, POINT_B], swapCandidates: [POINT_B] },
    duration: { transitMinutes: 0, walkMinutes: 4, dwellMinutes: 8 },
  }],
  duration: { transitMinutes: 0, walkMinutes: 4, dwellMinutes: 8 },
  totalPointCount: 2,
};
const ENTRY = { entryId: "e-1", pointId: "a", checkedInAt: "2026-12-20T00:00:00.000Z" };
const CTX = { waitUntil: (promise: Promise<unknown>) => { void promise; }, passThroughOnException: () => undefined } as unknown as ExecutionContext;
const ABSENT = () => Promise.resolve({ ok: false, reason: "absent" } as const);

function fakeCatalog(): { fetch: (request: Request) => Promise<Response> } {
  return { fetch: () => Promise.resolve(Response.json(DRAFT)) };
}

function appWith(deps: WorkerDeps = {}) {
  return createWorkerApp({
    authenticate: ABSENT,
    v2Sessions: new MemoryV2SessionStore(),
    v2CheckIns: new MemoryV2CheckInStore(),
    v2Claims: new MemoryV2GuestClaimStore(),
    ...deps,
  });
}

async function send(
  app: ReturnType<typeof createWorkerApp>,
  path: string,
  init: RequestInit,
  token?: string,
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (token !== undefined) headers.set(GUEST_TOKEN_HEADER, token);
  return await app.request(`https://api.test${path}`, { ...init, headers }, gatewayEnv({ CATALOG: fakeCatalog() }), CTX);
}

function jsonInit(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

void test("unauthenticated session reads/writes require a guest token and bind its digest", async () => {
  const app = appWith();
  const missing = await send(app, "/v1/v2/sessions/s-1/stream", jsonInit({ request: { pointIds: ["a"] } }));
  assert.equal(missing.status, 401);
  const missingGet = await send(app, "/v1/v2/sessions/s-1/stream", { method: "GET" });
  assert.equal(missingGet.status, 401);
  const created = await send(app, "/v1/v2/sessions/s-1/stream", jsonInit({ request: { pointIds: ["a"] } }), "token-a");
  assert.equal(created.status, 200);
  const ownerRead = await send(app, "/v1/v2/sessions/s-1/stream", { method: "GET" }, "token-a");
  assert.equal(ownerRead.status, 200);
  const wrongToken = await send(app, "/v1/v2/sessions/s-1/stream", { method: "GET" }, "token-b");
  assert.equal(wrongToken.status, 403);
  const wrongSwap = await send(app, "/v1/v2/itinerary/swap", jsonInit({ sessionId: "s-1", groupId: "a", replacementPointId: "b" }), "token-b");
  assert.equal(wrongSwap.status, 403);
  const wrongMessage = await send(app, "/v1/v2/sessions/s-1/messages", jsonInit({ text: "hi" }), "token-b");
  assert.equal(wrongMessage.status, 403);
});

void test("unauthenticated outbox sync requires a guest token and rejects another device token", async () => {
  const app = appWith();
  const missing = await send(app, "/v1/v2/check-in-outbox/sync", jsonInit({ deviceId: "dev-1", entries: [ENTRY] }));
  assert.equal(missing.status, 401);
  const accepted = await send(app, "/v1/v2/check-in-outbox/sync", jsonInit({ deviceId: "dev-1", entries: [ENTRY] }), "token-a");
  assert.equal(accepted.status, 200);
  const wrong = await send(app, "/v1/v2/check-in-outbox/sync", jsonInit({ deviceId: "dev-1", entries: [ENTRY] }), "token-b");
  assert.equal(wrong.status, 403);
  const replay = await send(app, "/v1/v2/check-in-outbox/sync", jsonInit({ deviceId: "dev-1", entries: [ENTRY] }), "token-a");
  assert.deepEqual(await replay.json(), { results: [{ entryId: "e-1", status: "already_applied" }] });
});

void test("a claimed owner may read/write without a token while another account is forbidden", async () => {
  const sessions = new MemoryV2SessionStore();
  const checkIns = new MemoryV2CheckInStore();
  const claims = new MemoryV2GuestClaimStore();
  const appWithAuth = (userId: string) => appWith({
    v2Sessions: sessions, v2CheckIns: checkIns, v2Claims: claims,
    authenticate: () => Promise.resolve({ ok: true, userId, userType: "human" } as const),
  });
  const owner = appWithAuth("u1");
  const stranger = appWithAuth("u2");
  const created = await send(owner, "/v1/v2/sessions/s-1/stream", jsonInit({ request: { pointIds: ["a"] } }), "token-a");
  assert.equal(created.status, 200);
  const ownerNoToken = await send(owner, "/v1/v2/sessions/s-1/stream", { method: "GET" });
  assert.equal(ownerNoToken.status, 200);
  const ownerToken = await send(owner, "/v1/v2/sessions/s-1/stream", { method: "GET" }, "token-a");
  assert.equal(ownerToken.status, 200);
  const strangerNoToken = await send(stranger, "/v1/v2/sessions/s-1/stream", { method: "GET" });
  assert.equal(strangerNoToken.status, 403);
  const strangerWrongToken = await send(stranger, "/v1/v2/sessions/s-1/stream", { method: "GET" }, "token-b");
  assert.equal(strangerWrongToken.status, 403);
});

void test("authenticated session creation without a token binds the account as claimed owner", async () => {
  const sessions = new MemoryV2SessionStore();
  const owner = appWith({ v2Sessions: sessions, authenticate: () => Promise.resolve({ ok: true, userId: "u1", userType: "human" } as const) });
  const stranger = appWith({ v2Sessions: sessions, authenticate: () => Promise.resolve({ ok: true, userId: "u2", userType: "human" } as const) });
  const created = await send(owner, "/v1/v2/sessions/s-1/stream", jsonInit({ request: { pointIds: ["a"] } }));
  assert.equal(created.status, 200);
  const ownerRead = await send(owner, "/v1/v2/sessions/s-1/stream", { method: "GET" });
  assert.equal(ownerRead.status, 200);
  const strangerRead = await send(stranger, "/v1/v2/sessions/s-1/stream", { method: "GET" });
  assert.equal(strangerRead.status, 403);
});
