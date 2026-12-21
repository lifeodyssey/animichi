import test from "node:test";
import assert from "node:assert/strict";
import type { ItineraryDraftPart } from "@animichi/contract";
import { createWorkerApp, type WorkerDeps } from "../src/app.ts";
import type { AuthResult } from "../src/identity/auth.ts";
import { MemoryV2CheckInStore } from "../src/v2/check-in-store.ts";
import { MemoryV2GuestClaimStore } from "../src/v2/guest-claim-store.ts";
import { GUEST_TOKEN_HEADER } from "../src/v2/guest-token.ts";
import { MemoryV2SessionStore } from "../src/v2/session-store.ts";
import { handleV2Request, type V2SurfaceDeps } from "../src/v2/surface.ts";
import { fakeGuard, type GuardCall } from "./doubles/guard-doubles.ts";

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
const CTX = { waitUntil: (promise: Promise<unknown>) => { void promise; }, passThroughOnException: () => undefined } as unknown as ExecutionContext;
const IP = "203.0.113.10";
const INVALID: AuthResult = { ok: false, reason: "invalid" };
const UNVERIFIABLE: AuthResult = { ok: false, reason: "unverifiable", detail: "status 503" };
const ABSENT: AuthResult = { ok: false, reason: "absent" };

interface Probe {
  readonly calls: GuardCall[];
  readonly app: ReturnType<typeof createWorkerApp>;
  readonly anonymousApp: ReturnType<typeof createWorkerApp>;
  readonly env: never;
  catalogCalls(): number;
  recognitionCalls(): number;
}

function probe(auth: AuthResult): Probe {
  const calls: GuardCall[] = [];
  const { namespace } = fakeGuard(1_800_000_000_000, calls);
  let catalog = 0;
  let recognition = 0;
  const deps: WorkerDeps = {
    authenticate: () => Promise.resolve(auth),
    v2Screenshots: { recognize: () => { recognition += 1; return []; } },
  };
  const env = {
    EDGE_GUARD: namespace,
    ANON_RATE_LIMIT: "1",
    ANON_RATE_LIMIT_WINDOW_SECONDS: "60",
    CATALOG: { fetch: () => { catalog += 1; return Promise.resolve(Response.json(DRAFT)); } },
  } as never;
  return {
    calls,
    app: createWorkerApp(deps),
    anonymousApp: createWorkerApp({ authenticate: () => Promise.resolve(ABSENT) }),
    env,
    catalogCalls: () => catalog,
    recognitionCalls: () => recognition,
  };
}

function authHeaders(): Record<string, string> {
  return {
    authorization: "Bearer rejected",
    "content-type": "application/json",
    "CF-Connecting-IP": IP,
    [GUEST_TOKEN_HEADER]: "token-a",
  };
}

function planRequest(): RequestInit {
  return { method: "POST", headers: authHeaders(), body: JSON.stringify({ pointIds: ["a"] }) };
}

function recognizeRequest(): RequestInit {
  return { method: "POST", headers: authHeaders(), body: JSON.stringify({ screenshotCount: 1 }) };
}

interface DirectSurface {
  readonly deps: V2SurfaceDeps;
  catalogCalls(): number;
  recognitionCalls(): number;
}

function directSurface(auth: AuthResult): DirectSurface {
  let catalog = 0;
  let recognition = 0;
  const deps: V2SurfaceDeps = {
    env: { CATALOG: { fetch: () => { catalog += 1; return Promise.resolve(Response.json(DRAFT)); } } },
    sessions: new MemoryV2SessionStore(),
    checkIns: new MemoryV2CheckInStore(),
    claims: new MemoryV2GuestClaimStore(),
    screenshots: { recognize: () => { recognition += 1; return []; } },
    authenticate: () => Promise.resolve(auth),
  };
  return { deps, catalogCalls: () => catalog, recognitionCalls: () => recognition };
}

function anonPlanRequest(): RequestInit {
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "CF-Connecting-IP": IP,
      [GUEST_TOKEN_HEADER]: "token-a",
    },
    body: JSON.stringify({ pointIds: ["a"] }),
  };
}

void test("invalid Authorization is rejected before rate limiting, catalog, or screenshot recognition", async () => {
  const p = probe(INVALID);
  const plan = await p.app.request("https://api.test/v1/v2/itinerary/plan", planRequest(), p.env, CTX);
  const recognize = await p.app.request("https://api.test/v1/v2/screenshots/recognize", recognizeRequest(), p.env, CTX);
  assert.equal(plan.status, 401);
  assert.equal(recognize.status, 401);
  assert.equal(p.catalogCalls(), 0);
  assert.equal(p.recognitionCalls(), 0);
  assert.equal(p.calls.length, 0);
  assert.equal((await p.anonymousApp.request("https://api.test/v1/v2/itinerary/plan", anonPlanRequest(), p.env, CTX)).status, 200);
});

void test("unverifiable Authorization is rejected before rate limiting, catalog, or screenshot recognition", async () => {
  const p = probe(UNVERIFIABLE);
  const plan = await p.app.request("https://api.test/v1/v2/itinerary/plan", planRequest(), p.env, CTX);
  const recognize = await p.app.request("https://api.test/v1/v2/screenshots/recognize", recognizeRequest(), p.env, CTX);
  assert.equal(plan.status, 503);
  assert.equal(recognize.status, 503);
  assert.equal(p.catalogCalls(), 0);
  assert.equal(p.recognitionCalls(), 0);
  assert.equal(p.calls.length, 0);
  assert.equal((await p.anonymousApp.request("https://api.test/v1/v2/itinerary/plan", anonPlanRequest(), p.env, CTX)).status, 200);
});

void test("the pure v2 surface rejects invalid Authorization before catalog or recognition", async () => {
  const surface = directSurface(INVALID);
  const plan = await handleV2Request(new Request("https://api.test/v1/v2/itinerary/plan", planRequest()), surface.deps);
  const recognize = await handleV2Request(new Request("https://api.test/v1/v2/screenshots/recognize", recognizeRequest()), surface.deps);
  assert.equal(plan.status, 401);
  assert.equal(recognize.status, 401);
  assert.equal(surface.catalogCalls(), 0);
  assert.equal(surface.recognitionCalls(), 0);
});

void test("the pure v2 surface rejects unverifiable Authorization before catalog or recognition", async () => {
  const surface = directSurface(UNVERIFIABLE);
  const plan = await handleV2Request(new Request("https://api.test/v1/v2/itinerary/plan", planRequest()), surface.deps);
  const recognize = await handleV2Request(new Request("https://api.test/v1/v2/screenshots/recognize", recognizeRequest()), surface.deps);
  assert.equal(plan.status, 503);
  assert.equal(recognize.status, 503);
  assert.equal(surface.catalogCalls(), 0);
  assert.equal(surface.recognitionCalls(), 0);
});

void test("GET /v1/v2/auth/status remains tolerant of rejected credentials", async () => {
  const invalid = probe(INVALID);
  const invalidStatus = await invalid.app.request("https://api.test/v1/v2/auth/status", { method: "GET" }, invalid.env, CTX);
  assert.equal(invalidStatus.status, 200);
  assert.deepEqual(await invalidStatus.json(), { status: "signed_out" });
  const unverifiable = probe(UNVERIFIABLE);
  const unverifiableStatus = await unverifiable.app.request("https://api.test/v1/v2/auth/status", { method: "GET" }, unverifiable.env, CTX);
  assert.equal(unverifiableStatus.status, 200);
  assert.deepEqual(await unverifiableStatus.json(), { status: "signed_out" });
});
