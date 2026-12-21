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
const SAVED_ROUTE = SavedRoute.parse({
  id: "00000000-0000-4000-8000-000000000001",
  title: "Kyoto",
  point_ids: ["a", "b"],
  status: "saved",
  saved_at: null,
  updated_at: "2026-12-20T00:00:00.000Z",
});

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

async function seedGuest(
  guest: ReturnType<typeof createWorkerApp>,
  env: unknown,
): Promise<void> {
  await send(guest, env, "/v1/v2/sessions/s-1/stream", jsonInit({ request: { pointIds: ["a"] } }), "token-a");
  await send(guest, env, "/v1/v2/check-in-outbox/sync", jsonInit({ deviceId: "dev-1", entries: [ENTRY] }), "token-a");
}

void test("metadata-only guest claim followed by route details persists the route and upgrades the claim row", async () => {
  const guard = persistentSqliteGuard();
  let usersCalls = 0;
  const env = {
    EDGE_GUARD: guard.namespace,
    CATALOG: fakeCatalog(),
    USERS: {
      fetch: () => {
        usersCalls += 1;
        return Promise.resolve(Response.json(SAVED_ROUTE));
      },
    },
  };
  const guest = appWith({ authenticate: ABSENT });
  const user = appWith({ authenticate: userAuth("u1") });
  await seedGuest(guest, env);
  const metadata = await send(user, env, "/v1/v2/guest/claim", jsonInit({
    deviceId: "dev-1", sessionId: "s-1", guestDraftId: "d-1",
  }), "token-a");
  assert.equal(metadata.status, 200);
  const placeholder = await metadata.json<{ claimedRouteId: string }>();
  assert.match(placeholder.claimedRouteId, /^[0-9a-f-]{36}$/);
  assert.equal(usersCalls, 0);

  const withRoute = await send(appWith({ authenticate: userAuth("u1") }), env, "/v1/v2/guest/claim", jsonInit({
    deviceId: "dev-1", sessionId: "s-1", guestDraftId: "d-1", title: "Kyoto", pointIds: ["a", "b"],
  }), "token-a");
  assert.equal(withRoute.status, 200);
  assert.deepEqual(await withRoute.json(), { claimedRouteId: SAVED_ROUTE.id });
  assert.equal(usersCalls, 1);

  const cached = await send(appWith({ authenticate: userAuth("u1") }), env, "/v1/v2/guest/claim", jsonInit({
    deviceId: "dev-1", sessionId: "s-1", guestDraftId: "d-1", title: "Kyoto", pointIds: ["a", "b"],
  }), "token-a");
  assert.deepEqual(await cached.json(), { claimedRouteId: SAVED_ROUTE.id });
  assert.equal(usersCalls, 1);
  const claimDb = guard.shardDb(v2GuestClaimShardName("u1"));
  assert.ok(claimDb);
  const row = claimDb.prepare("SELECT claimed_route_id, route_persisted FROM v2_guest_claims").get() as Record<string, unknown>;
  assert.deepEqual({ ...row }, { claimed_route_id: SAVED_ROUTE.id, route_persisted: 1 });
});

void test("a second signed-in account with the original guest token cannot overwrite claim ownership", async () => {
  const guard = persistentSqliteGuard();
  const env = { EDGE_GUARD: guard.namespace, CATALOG: fakeCatalog() };
  const guest = appWith({ authenticate: ABSENT });
  const owner = appWith({ authenticate: userAuth("u1") });
  const intruder = appWith({ authenticate: userAuth("u2") });
  await seedGuest(guest, env);
  const claimed = await send(owner, env, "/v1/v2/guest/claim", jsonInit({
    deviceId: "dev-1", sessionId: "s-1", guestDraftId: "d-1",
  }), "token-a");
  assert.equal(claimed.status, 200);
  const { claimedRouteId } = await claimed.json<{ claimedRouteId: string }>();

  const stolen = await send(intruder, env, "/v1/v2/guest/claim", jsonInit({
    deviceId: "dev-1", sessionId: "s-1", guestDraftId: "d-1",
  }), "token-a");
  assert.equal(stolen.status, 403);
  const intruderStream = await send(intruder, env, "/v1/v2/sessions/s-1/stream", { method: "GET" }, "token-a");
  assert.equal(intruderStream.status, 403);
  const intruderSync = await send(intruder, env, "/v1/v2/check-in-outbox/sync", jsonInit({
    deviceId: "dev-1", entries: [ENTRY],
  }), "token-a");
  assert.equal(intruderSync.status, 403);

  const retained = await send(appWith({ authenticate: userAuth("u1") }), env, "/v1/v2/guest/claim", jsonInit({
    deviceId: "dev-1", sessionId: "s-1", guestDraftId: "d-1",
  }), "token-a");
  assert.equal(retained.status, 200);
  assert.deepEqual(await retained.json(), { claimedRouteId });
  const ownerStream = await send(owner, env, "/v1/v2/sessions/s-1/stream", { method: "GET" }, "token-a");
  assert.equal(ownerStream.status, 200);
  const sessionDb = guard.shardDb(v2SessionShardName("s-1"));
  assert.ok(sessionDb);
  const sessionRow = sessionDb.prepare("SELECT claimed_user_id FROM v2_sessions WHERE session_id = ?").get("s-1") as Record<string, unknown>;
  assert.equal(sessionRow.claimed_user_id, "u1");
  const deviceDb = guard.shardDb(v2CheckInShardName("dev-1"));
  assert.ok(deviceDb);
  const deviceRow = deviceDb.prepare("SELECT claimed_user_id FROM v2_check_in_owners").get() as Record<string, unknown>;
  assert.equal(deviceRow.claimed_user_id, "u1");
});
