import test from "node:test";
import assert from "node:assert/strict";
import { SavedRoute, type ItineraryDraftPart } from "@animichi/contract";
import { createWorkerApp } from "../src/app.ts";
import { MemoryV2CheckInStore } from "../src/v2/check-in-store.ts";
import { MemoryV2GuestClaimStore, type V2GuestClaimStore } from "../src/v2/guest-claim-store.ts";
import { GUEST_TOKEN_HEADER } from "../src/v2/guest-token.ts";
import { MemoryV2SessionStore, type V2SessionStorePort } from "../src/v2/session-store.ts";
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
const SAVED_ROUTE = SavedRoute.parse({
  id: "00000000-0000-4000-8000-000000000001",
  title: "Kyoto",
  point_ids: ["a"],
  status: "saved",
  saved_at: null,
  updated_at: "2026-12-20T00:00:00.000Z",
});
const CLAIM_BODY = { deviceId: "dev-1", sessionId: "s-1", guestDraftId: "d-1", title: "Kyoto", pointIds: ["a"] };

interface ClaimStores {
  readonly v2Sessions: V2SessionStorePort;
  readonly v2CheckIns: MemoryV2CheckInStore;
  readonly v2Claims: V2GuestClaimStore;
}

function fakeCatalog(): { fetch: (request: Request) => Promise<Response> } {
  return { fetch: () => Promise.resolve(Response.json(DRAFT)) };
}

function userAuth(userId: string) {
  return () => Promise.resolve({ ok: true, userId, userType: "human" } as const);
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

async function seedGuest(stores: ClaimStores, env: unknown): Promise<void> {
  const guest = createWorkerApp({ authenticate: ABSENT, ...stores });
  await send(guest, env, "/v1/v2/sessions/s-1/stream", jsonInit({ request: { pointIds: ["a"] } }), "token-a");
  await send(guest, env, "/v1/v2/check-in-outbox/sync", jsonInit({ deviceId: "dev-1", entries: [ENTRY] }), "token-a");
}

function synchronizedClaims(base: MemoryV2GuestClaimStore): V2GuestClaimStore {
  let lookups = 0;
  let release = (): void => undefined;
  const bothLookedUp = new Promise<void>((resolve) => { release = resolve; });
  return {
    lookup: async (userId, deviceId, guestDraftId) => {
      lookups += 1;
      if (lookups === 2) release();
      await bothLookedUp;
      return base.lookup(userId, deviceId, guestDraftId);
    },
    claim: (input) => base.claim(input),
  };
}

function orderedSessions(base: MemoryV2SessionStore, aClaimed: Promise<void>, releaseA: () => void): V2SessionStorePort {
  return {
    ensure: (sessionId, access) => base.ensure(sessionId, access),
    record: (sessionId, parts, access, request) => base.record(sessionId, parts, access, request),
    swap: (request, access) => base.swap(request, access),
    expire: (sessionId) => { base.expire(sessionId); },
    verifyOwner: (sessionId, tokenDigest, userId) => base.verifyOwner(sessionId, tokenDigest, userId),
    claimOwner: async (sessionId, userId) => {
      if (userId === "u2") await aClaimed;
      base.claimOwner(sessionId, userId);
      if (userId === "u1") releaseA();
    },
  };
}

void test("concurrent guest claims reserve ownership before persisting and the losing account writes nothing", async () => {
  const sessions = new MemoryV2SessionStore();
  const checkIns = new MemoryV2CheckInStore();
  const claims = new MemoryV2GuestClaimStore();
  let releaseA = (): void => undefined;
  const aClaimed = new Promise<void>((resolve) => { releaseA = resolve; });
  const stores: ClaimStores = {
    v2Sessions: orderedSessions(sessions, aClaimed, releaseA),
    v2CheckIns: checkIns,
    v2Claims: synchronizedClaims(claims),
  };
  const usersCalls: string[] = [];
  const env = gatewayEnv({
    CATALOG: fakeCatalog(),
    USERS: {
      fetch: (request: Request) => {
        usersCalls.push(request.headers.get("X-User-Id") ?? "");
        return Promise.resolve(Response.json(SAVED_ROUTE));
      },
    },
  });
  await seedGuest(stores, env);
  const appA = createWorkerApp({ ...stores, authenticate: userAuth("u1") });
  const appB = createWorkerApp({ ...stores, authenticate: userAuth("u2") });
  const [responseA, responseB] = await Promise.all([
    send(appA, env, "/v1/v2/guest/claim", jsonInit(CLAIM_BODY), "token-a"),
    send(appB, env, "/v1/v2/guest/claim", jsonInit(CLAIM_BODY), "token-a"),
  ]);
  assert.equal(responseA.status, 200);
  assert.equal(responseB.status, 403);
  assert.deepEqual(await responseA.json(), { claimedRouteId: SAVED_ROUTE.id });
  assert.deepEqual(usersCalls, ["u1"]);
  assert.equal(claims.lookup("u2", "dev-1", "d-1"), undefined);
});

void test("the winning owner retries a guest claim after a transient users failure", async () => {
  const sessions = new MemoryV2SessionStore();
  const checkIns = new MemoryV2CheckInStore();
  const claims = new MemoryV2GuestClaimStore();
  const stores: ClaimStores = { v2Sessions: sessions, v2CheckIns: checkIns, v2Claims: claims };
  let usersCalls = 0;
  const env = gatewayEnv({
    CATALOG: fakeCatalog(),
    USERS: {
      fetch: () => {
        usersCalls += 1;
        if (usersCalls === 1) return Promise.resolve(Response.json({ error: { code: "unavailable" } }, { status: 503 }));
        return Promise.resolve(Response.json(SAVED_ROUTE));
      },
    },
  });
  await seedGuest(stores, env);
  const owner = createWorkerApp({ ...stores, authenticate: userAuth("u1") });
  const failed = await send(owner, env, "/v1/v2/guest/claim", jsonInit(CLAIM_BODY), "token-a");
  assert.equal(failed.status, 502);
  assert.equal(usersCalls, 1);
  assert.equal(claims.lookup("u1", "dev-1", "d-1"), undefined);
  const stolen = await send(createWorkerApp({ ...stores, authenticate: userAuth("u2") }), env, "/v1/v2/guest/claim", jsonInit(CLAIM_BODY), "token-a");
  assert.equal(stolen.status, 403);
  assert.equal(usersCalls, 1);
  const retried = await send(owner, env, "/v1/v2/guest/claim", jsonInit(CLAIM_BODY), "token-a");
  assert.equal(retried.status, 200);
  assert.deepEqual(await retried.json(), { claimedRouteId: SAVED_ROUTE.id });
  assert.equal(usersCalls, 2);
  const record = claims.lookup("u1", "dev-1", "d-1");
  assert.ok(record);
  assert.equal(record.routePersisted, true);
  assert.equal(record.claimedRouteId, SAVED_ROUTE.id);
});
