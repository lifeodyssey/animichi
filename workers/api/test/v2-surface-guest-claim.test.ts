/**
 * SUT: `workers/api/src/v2/surface.ts` (`POST /v1/v2/guest/claim`).
 * Guards fail-closed route persistence when `USERS` is unbound or returns an
 * invalid `SavedRoute` payload, ensuring no premature ownership write,
 * fabricated `claimedRouteId`, or claim record blocks later retries.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { SavedRoute, type ItineraryDraftPart } from "@animichi/contract";
import { createWorkerApp, type WorkerDeps } from "../src/app.ts";
import { v2CheckInShardName } from "../src/v2/check-in-store.ts";
import { v2GuestClaimShardName } from "../src/v2/guest-claim-store.ts";
import { GUEST_TOKEN_HEADER } from "../src/v2/guest-token.ts";
import { v2SessionShardName } from "../src/v2/session-constants.ts";
import { persistentSqliteGuard, type PersistentSqliteGuard } from "./doubles/persistent-sqlite-guard.ts";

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
  id: "00000000-0000-4000-8000-000000000077",
  title: "Kyoto",
  point_ids: ["a", "b"],
  status: "saved",
  saved_at: null,
  updated_at: "2026-12-20T00:00:00.000Z",
});
const CLAIM_WITH_ROUTE = {
  deviceId: "dev-1",
  sessionId: "s-1",
  guestDraftId: "d-1",
  title: "Kyoto",
  pointIds: ["a", "b"],
};

function fakeCatalog(): { fetch: (request: Request) => Promise<Response> } {
  return { fetch: () => Promise.resolve(Response.json(DRAFT)) };
}

function userAuth(userId: string): NonNullable<WorkerDeps["authenticate"]> {
  return () => Promise.resolve({ ok: true, userId, userType: "human" } as const);
}

function jsonPost(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

async function sendClaimSurface(
  app: ReturnType<typeof createWorkerApp>,
  env: unknown,
  path: string,
  init: RequestInit,
  token?: string,
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (token !== undefined) headers.set(GUEST_TOKEN_HEADER, token);
  return app.request(`https://api.test${path}`, { ...init, headers }, env as never, CTX);
}

async function seedOwnedGuest(env: unknown): Promise<void> {
  const guest = createWorkerApp({ authenticate: ABSENT });
  await sendClaimSurface(guest, env, "/v1/v2/sessions/s-1/stream", jsonPost({ request: { pointIds: ["a"] } }), "token-a");
  await sendClaimSurface(guest, env, "/v1/v2/check-in-outbox/sync", jsonPost({ deviceId: "dev-1", entries: [ENTRY] }), "token-a");
}

function storedClaimRows(guard: PersistentSqliteGuard, userId: string): readonly Record<string, unknown>[] {
  const db = guard.shardDb(v2GuestClaimShardName(userId));
  assert.ok(db);
  return db.prepare("SELECT claimed_route_id, route_persisted FROM v2_guest_claims WHERE user_id = ?")
    .all(userId)
    .map((row) => ({ ...(row as Record<string, unknown>) }));
}

function claimedOwners(guard: PersistentSqliteGuard): { sessionOwner: unknown; deviceOwner: unknown } {
  const sessionDb = guard.shardDb(v2SessionShardName("s-1"));
  const deviceDb = guard.shardDb(v2CheckInShardName("dev-1"));
  assert.ok(sessionDb);
  assert.ok(deviceDb);
  const session = sessionDb.prepare("SELECT claimed_user_id FROM v2_sessions WHERE session_id = 's-1'").get() as { claimed_user_id: unknown };
  const device = deviceDb.prepare("SELECT claimed_user_id FROM v2_check_in_owners WHERE device_id = 'dev-1'").get() as { claimed_user_id: unknown };
  return { sessionOwner: session.claimed_user_id, deviceOwner: device.claimed_user_id };
}

void test("route-persisting guest claim fails closed with 503 before ownership writes when USERS is unbound", async () => {
  const guard = persistentSqliteGuard();
  const envWithoutUsers = { EDGE_GUARD: guard.namespace, CATALOG: fakeCatalog() };
  await seedOwnedGuest(envWithoutUsers);
  const firstUser = createWorkerApp({ authenticate: userAuth("u1") });
  const secondUser = createWorkerApp({ authenticate: userAuth("u2") });

  const failed = await sendClaimSurface(firstUser, envWithoutUsers, "/v1/v2/guest/claim", jsonPost(CLAIM_WITH_ROUTE), "token-a");
  assert.equal(failed.status, 503);
  const failedBody = await failed.json<{ error: { code: string } }>();
  assert.equal(failedBody.error.code, "upstream_unavailable");
  assert.deepEqual(storedClaimRows(guard, "u1"), []);
  assert.deepEqual(claimedOwners(guard), { sessionOwner: null, deviceOwner: null });

  let usersCalls = 0;
  const envWithUsers = {
    ...envWithoutUsers,
    USERS: { fetch: () => { usersCalls += 1; return Promise.resolve(Response.json(SAVED_ROUTE)); } },
  };
  const claimedBySecond = await sendClaimSurface(secondUser, envWithUsers, "/v1/v2/guest/claim", jsonPost(CLAIM_WITH_ROUTE), "token-a");
  assert.equal(claimedBySecond.status, 200);
  assert.deepEqual(await claimedBySecond.json(), { claimedRouteId: SAVED_ROUTE.id });
  assert.equal(usersCalls, 1);
  assert.deepEqual(claimedOwners(guard), { sessionOwner: "u2", deviceOwner: "u2" });
  assert.deepEqual(storedClaimRows(guard, "u2"), [{ claimed_route_id: SAVED_ROUTE.id, route_persisted: 1 }]);
});

void test("route upgrade after metadata-only guest claim fails closed with 503 when USERS is unbound", async () => {
  const guard = persistentSqliteGuard();
  const envWithoutUsers = { EDGE_GUARD: guard.namespace, CATALOG: fakeCatalog() };
  await seedOwnedGuest(envWithoutUsers);
  const user = createWorkerApp({ authenticate: userAuth("u1") });

  const metadataOnly = await sendClaimSurface(
    user, envWithoutUsers, "/v1/v2/guest/claim", jsonPost({ deviceId: "dev-1", sessionId: "s-1", guestDraftId: "d-1" }), "token-a",
  );
  assert.equal(metadataOnly.status, 200);
  const placeholder = await metadataOnly.json<{ claimedRouteId: string }>();
  assert.deepEqual(storedClaimRows(guard, "u1"), [{ claimed_route_id: placeholder.claimedRouteId, route_persisted: 0 }]);

  const blockedUpgrade = await sendClaimSurface(user, envWithoutUsers, "/v1/v2/guest/claim", jsonPost(CLAIM_WITH_ROUTE), "token-a");
  assert.equal(blockedUpgrade.status, 503);
  assert.deepEqual(storedClaimRows(guard, "u1"), [{ claimed_route_id: placeholder.claimedRouteId, route_persisted: 0 }]);

  const envWithUsers = {
    ...envWithoutUsers,
    USERS: { fetch: () => Promise.resolve(Response.json(SAVED_ROUTE)) },
  };
  const upgraded = await sendClaimSurface(user, envWithUsers, "/v1/v2/guest/claim", jsonPost(CLAIM_WITH_ROUTE), "token-a");
  assert.equal(upgraded.status, 200);
  assert.deepEqual(await upgraded.json(), { claimedRouteId: SAVED_ROUTE.id });
  assert.deepEqual(storedClaimRows(guard, "u1"), [{ claimed_route_id: SAVED_ROUTE.id, route_persisted: 1 }]);
});

void test("route-persisting guest claim rejects malformed 200 payloads from USERS with 502 and recovers on retry", async () => {
  const guard = persistentSqliteGuard();
  const responses = [
    Response.json({ id: "not-a-uuid", ok: true }, { status: 200 }),
    new Response("not-json", { status: 200, headers: { "content-type": "application/json" } }),
    Response.json(SAVED_ROUTE, { status: 200 }),
  ];
  let callIndex = 0;
  const env = {
    EDGE_GUARD: guard.namespace,
    CATALOG: fakeCatalog(),
    USERS: {
      fetch: () => {
        const next = responses[callIndex] ?? Response.json(SAVED_ROUTE);
        callIndex += 1;
        return Promise.resolve(next);
      },
    },
  };
  await seedOwnedGuest(env);
  const user = createWorkerApp({ authenticate: userAuth("u1") });

  const malformed = await sendClaimSurface(user, env, "/v1/v2/guest/claim", jsonPost(CLAIM_WITH_ROUTE), "token-a");
  assert.equal(malformed.status, 502);
  assert.equal((await malformed.json<{ error: { code: string } }>()).error.code, "upstream_unavailable");
  assert.deepEqual(storedClaimRows(guard, "u1"), []);

  const corruptJson = await sendClaimSurface(user, env, "/v1/v2/guest/claim", jsonPost(CLAIM_WITH_ROUTE), "token-a");
  assert.equal(corruptJson.status, 502);
  assert.deepEqual(storedClaimRows(guard, "u1"), []);

  const recovered = await sendClaimSurface(user, env, "/v1/v2/guest/claim", jsonPost(CLAIM_WITH_ROUTE), "token-a");
  assert.equal(recovered.status, 200);
  assert.deepEqual(await recovered.json(), { claimedRouteId: SAVED_ROUTE.id });
  assert.equal(callIndex, 3);
  assert.deepEqual(storedClaimRows(guard, "u1"), [{ claimed_route_id: SAVED_ROUTE.id, route_persisted: 1 }]);
});
