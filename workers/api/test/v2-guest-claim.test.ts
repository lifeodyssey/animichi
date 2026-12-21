import test from "node:test";
import assert from "node:assert/strict";
import { SavedRoute, type ItineraryDraftPart } from "@animichi/contract";
import { createWorkerApp, type WorkerDeps } from "../src/app.ts";
import { GUEST_TOKEN_HEADER } from "../src/v2/guest-token.ts";
import { v2CheckInShardName } from "../src/v2/check-in-store.ts";
import { v2GuestClaimShardName } from "../src/v2/guest-claim-store.ts";
import { v2SessionShardName } from "../src/v2/session-constants.ts";
import { persistentSqliteGuard } from "./doubles/persistent-sqlite-guard.ts";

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

function userAuth(userId: string) {
  return () => Promise.resolve({ ok: true, userId, userType: "human" } as const);
}

function appWith(deps: WorkerDeps) {
  return createWorkerApp(deps);
}

async function send(
  app: ReturnType<typeof createWorkerApp>,
  env: unknown,
  path: string,
  init: RequestInit,
  token?: string,
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (token !== undefined) headers.set(GUEST_TOKEN_HEADER, token);
  return await app.request(`https://api.test${path}`, { ...init, headers }, env as never, CTX);
}

function jsonInit(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

void test("guest claim rejects unauthenticated callers and callers without matching guest ownership", async () => {
  const guard = persistentSqliteGuard();
  const env = { EDGE_GUARD: guard.namespace, CATALOG: fakeCatalog() };
  const guest = appWith({ authenticate: ABSENT });
  const user = appWith({ authenticate: userAuth("u1") });
  assert.equal((await send(guest, env, "/v1/v2/sessions/s-1/stream", jsonInit({ request: { pointIds: ["a"] } }), "token-a")).status, 200);
  assert.equal((await send(guest, env, "/v1/v2/check-in-outbox/sync", jsonInit({ deviceId: "dev-1", entries: [ENTRY] }), "token-a")).status, 200);
  assert.equal((await send(guest, env, "/v1/v2/guest/claim", jsonInit({ deviceId: "dev-1", sessionId: "s-1" }), "token-a")).status, 401);
  assert.equal((await send(user, env, "/v1/v2/guest/claim", jsonInit({ deviceId: "dev-1", sessionId: "s-1" }), "token-b")).status, 403);
  assert.equal((await send(user, env, "/v1/v2/guest/claim", jsonInit({ deviceId: "dev-1", sessionId: "s-1" }))).status, 403);
  assert.equal((await send(user, env, "/v1/v2/guest/claim", jsonInit({ deviceId: "unknown-device" }), "token-a")).status, 403);
});

void test("guest claim persists idempotently across restarts, updates ownership, and keeps a stable route id", async () => {
  const guard = persistentSqliteGuard();
  const env = { EDGE_GUARD: guard.namespace, CATALOG: fakeCatalog() };
  const guest = appWith({ authenticate: ABSENT });
  const user = appWith({ authenticate: userAuth("u1") });
  await send(guest, env, "/v1/v2/sessions/s-1/stream", jsonInit({ request: { pointIds: ["a"] } }), "token-a");
  await send(guest, env, "/v1/v2/check-in-outbox/sync", jsonInit({ deviceId: "dev-1", entries: [ENTRY] }), "token-a");
  const first = await send(user, env, "/v1/v2/guest/claim", jsonInit({ deviceId: "dev-1", sessionId: "s-1", guestDraftId: "d-1" }), "token-a");
  assert.equal(first.status, 200);
  const firstBody = await first.json<{ claimedRouteId: string }>();
  assert.match(firstBody.claimedRouteId, /^[0-9a-f-]{36}$/);
  const repeat = await send(user, env, "/v1/v2/guest/claim", jsonInit({ deviceId: "dev-1", sessionId: "s-1", guestDraftId: "d-1" }), "token-a");
  assert.deepEqual(await repeat.json(), { claimedRouteId: firstBody.claimedRouteId });
  const restarted = appWith({ authenticate: userAuth("u1") });
  const afterRestart = await send(restarted, env, "/v1/v2/guest/claim", jsonInit({ deviceId: "dev-1", sessionId: "s-1", guestDraftId: "d-1" }), "token-a");
  assert.deepEqual(await afterRestart.json(), { claimedRouteId: firstBody.claimedRouteId });

  const claimDb = guard.shardDb(v2GuestClaimShardName("u1"));
  assert.ok(claimDb);
  const claimRow = claimDb.prepare("SELECT user_id, device_id, guest_draft_id, claimed_route_id FROM v2_guest_claims").get() as Record<string, unknown>;
  assert.deepEqual({ ...claimRow }, { user_id: "u1", device_id: "dev-1", guest_draft_id: "d-1", claimed_route_id: firstBody.claimedRouteId });
  const sessionDb = guard.shardDb(v2SessionShardName("s-1"));
  assert.ok(sessionDb);
  const sessionRow = sessionDb.prepare("SELECT owner_digest, claimed_user_id FROM v2_sessions WHERE session_id = ?").get("s-1") as Record<string, unknown>;
  assert.equal(sessionRow.claimed_user_id, "u1");
  assert.notEqual(sessionRow.owner_digest, "token-a");

  const ownerRead = await send(restarted, env, "/v1/v2/sessions/s-1/stream", { method: "GET" });
  assert.equal(ownerRead.status, 200);
  const ownerSync = await send(restarted, env, "/v1/v2/check-in-outbox/sync", jsonInit({ deviceId: "dev-1", entries: [ENTRY] }));
  assert.equal(ownerSync.status, 200);
  const stranger = appWith({ authenticate: userAuth("u2") });
  assert.equal((await send(stranger, env, "/v1/v2/sessions/s-1/stream", { method: "GET" })).status, 403);
  assert.equal((await send(stranger, env, "/v1/v2/check-in-outbox/sync", jsonInit({ deviceId: "dev-1", entries: [ENTRY] }))).status, 403);
});

void test("guest claim forwards the saved route to the users worker once and returns its stable id", async () => {
  const guard = persistentSqliteGuard();
  const calls: { url: string; headers: Headers; body: unknown }[] = [];
  const savedRoute = SavedRoute.parse({
    id: "00000000-0000-4000-8000-000000000001",
    title: "Kyoto",
    point_ids: ["a", "b"],
    status: "saved",
    saved_at: null,
    updated_at: "2026-12-20T00:00:00.000Z",
  });
  const env = {
    EDGE_GUARD: guard.namespace,
    CATALOG: fakeCatalog(),
    USERS: {
      fetch: async (request: Request) => {
        calls.push({ url: request.url, headers: request.headers, body: await request.json() });
        return Response.json(savedRoute);
      },
    },
  };
  const guest = appWith({ authenticate: ABSENT });
  const user = appWith({ authenticate: userAuth("u1") });
  await send(guest, env, "/v1/v2/sessions/s-1/stream", jsonInit({ request: { pointIds: ["a"] } }), "token-a");
  await send(guest, env, "/v1/v2/check-in-outbox/sync", jsonInit({ deviceId: "dev-1", entries: [ENTRY] }), "token-a");
  const claim = await send(user, env, "/v1/v2/guest/claim", jsonInit({
    deviceId: "dev-1", sessionId: "s-1", guestDraftId: "d-1", title: "Kyoto", pointIds: ["a", "b"],
  }), "token-a");
  assert.equal(claim.status, 200);
  assert.deepEqual(await claim.json(), { claimedRouteId: savedRoute.id });
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.ok(call);
  assert.equal(call.url, "https://users.internal/v1/users/saved-routes");
  assert.equal(call.headers.get("X-User-Id"), "u1");
  assert.equal(call.headers.get("X-User-Type"), "human");
  assert.match(call.headers.get("Idempotency-Key") ?? "", /^claim-[0-9a-f]{32}$/);
  assert.deepEqual(call.body, { title: "Kyoto", point_ids: ["a", "b"], status: "saved" });
  const retry = await send(appWith({ authenticate: userAuth("u1") }), env, "/v1/v2/guest/claim", jsonInit({
    deviceId: "dev-1", sessionId: "s-1", guestDraftId: "d-1", title: "Kyoto", pointIds: ["a", "b"],
  }), "token-a");
  assert.deepEqual(await retry.json(), { claimedRouteId: savedRoute.id });
  assert.equal(calls.length, 1);
});

void test("guest claim reserves ownership and fails upstream when the users binding cannot persist the route", async () => {
  const guard = persistentSqliteGuard();
  const env = {
    EDGE_GUARD: guard.namespace,
    CATALOG: fakeCatalog(),
    USERS: { fetch: () => Promise.resolve(Response.json({ error: { code: "unavailable" } }, { status: 503 })) },
  };
  const guest = appWith({ authenticate: ABSENT });
  const user = appWith({ authenticate: userAuth("u1") });
  await send(guest, env, "/v1/v2/check-in-outbox/sync", jsonInit({ deviceId: "dev-1", entries: [ENTRY] }), "token-a");
  const claim = await send(user, env, "/v1/v2/guest/claim", jsonInit({
    deviceId: "dev-1", guestDraftId: "d-1", title: "Kyoto", pointIds: ["a"],
  }), "token-a");
  assert.equal(claim.status, 502);
  const row = guard.shardDb(v2CheckInShardName("dev-1"))?.prepare("SELECT claimed_user_id FROM v2_check_in_owners").get() as
    Record<string, unknown> | undefined;
  assert.equal(row?.claimed_user_id, "u1");
});
