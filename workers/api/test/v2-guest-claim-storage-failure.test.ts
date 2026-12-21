import test from "node:test";
import assert from "node:assert/strict";
import type { ItineraryDraftPart } from "@animichi/contract";
import { createWorkerApp } from "../src/app.ts";
import type { GuardNamespace } from "../src/protect/guard-store.ts";
import { V2_CHECK_IN_OWNER_PATH } from "../src/v2/check-in-store.ts";
import { GUEST_TOKEN_HEADER } from "../src/v2/guest-token.ts";
import { V2_SESSION_PATH } from "../src/v2/session-constants.ts";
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
const USER = () => Promise.resolve({ ok: true, userId: "u1", userType: "human" } as const);

function fakeCatalog(): { fetch: (request: Request) => Promise<Response> } {
  return { fetch: () => Promise.resolve(Response.json(DRAFT)) };
}

async function isClaim(request: Request): Promise<boolean> {
  if (request.method !== "POST") return false;
  try {
    const body = await request.clone().json<{ action?: unknown }>();
    return body.action === "claim";
  } catch {
    return false;
  }
}

function failingClaims(base: GuardNamespace, failingPath: string): GuardNamespace {
  return {
    idFromName: (name) => base.idFromName(name),
    get: (id) => {
      const shard = base.get(id);
      return {
        fetch: async (request: Request): Promise<Response> => {
          if (new URL(request.url).pathname === failingPath && await isClaim(request)) {
            return Response.json({ error: "storage_unavailable" }, { status: 500 });
          }
          return await shard.fetch(request);
        },
      };
    },
  };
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

async function seedGuest(env: unknown): Promise<void> {
  const guest = createWorkerApp({ authenticate: ABSENT });
  await send(guest, env, "/v1/v2/sessions/s-1/stream", jsonInit({ request: { pointIds: ["a"] } }), "token-a");
  await send(guest, env, "/v1/v2/check-in-outbox/sync", jsonInit({ deviceId: "dev-1", entries: [ENTRY] }), "token-a");
}

async function assertRetryableClaimFailure(failingPath: string): Promise<void> {
  const guard = persistentSqliteGuard();
  const failingEnv = { EDGE_GUARD: failingClaims(guard.namespace, failingPath), CATALOG: fakeCatalog() };
  await seedGuest(failingEnv);
  const failed = await send(createWorkerApp({ authenticate: USER }), failingEnv, "/v1/v2/guest/claim", jsonInit({
    deviceId: "dev-1", sessionId: "s-1", guestDraftId: "d-1",
  }), "token-a");
  assert.notEqual(failed.status, 200);
  assert.ok(failed.status === 502 || failed.status === 503, `expected 502/503, got ${String(failed.status)}`);

  const healthyEnv = { EDGE_GUARD: guard.namespace, CATALOG: fakeCatalog() };
  const retried = await send(createWorkerApp({ authenticate: USER }), healthyEnv, "/v1/v2/guest/claim", jsonInit({
    deviceId: "dev-1", sessionId: "s-1", guestDraftId: "d-1",
  }), "token-a");
  assert.equal(retried.status, 200);
}

void test("a failed session claim answers 502/503 and a retry finishes ownership", async () => {
  await assertRetryableClaimFailure(V2_SESSION_PATH);
});

void test("a failed device claim answers 502/503 and a retry finishes ownership", async () => {
  await assertRetryableClaimFailure(V2_CHECK_IN_OWNER_PATH);
});
