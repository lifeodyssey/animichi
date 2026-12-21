import test from "node:test";
import assert from "node:assert/strict";
import { createWorkerApp } from "../src/app.ts";
import { GATEWAY_ROUTES } from "../src/gateway/route-table.ts";
import { RATE_LIMIT_ENVELOPE_FIELDS } from "../src/gateway/rate-policy.ts";
import { GUEST_TOKEN_HEADER } from "../src/v2/guest-token.ts";
import { fakeGuard } from "./doubles/guard-doubles.ts";

const CTX = { waitUntil: (promise: Promise<unknown>) => { void promise; }, passThroughOnException: () => undefined } as unknown as ExecutionContext;
const ABSENT = () => Promise.resolve({ ok: false, reason: "absent" } as const);

interface RouteCase {
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
}

const V2_ROUTE_CASES: readonly RouteCase[] = [
  { method: "POST", path: "/v1/v2/itinerary/plan", body: { pointIds: ["a"] } },
  { method: "POST", path: "/v1/v2/itinerary/swap", body: { sessionId: "s-1", groupId: "a", replacementPointId: "b" } },
  { method: "GET", path: "/v1/v2/sessions/s-1/stream" },
  { method: "POST", path: "/v1/v2/sessions/s-1/stream", body: {} },
  { method: "POST", path: "/v1/v2/sessions/s-1/messages", body: { text: "hi" } },
  { method: "POST", path: "/v1/v2/screenshots/recognize", body: { screenshotCount: 1 } },
  { method: "POST", path: "/v1/v2/check-in-outbox/sync", body: { deviceId: "dev-1", entries: [{ entryId: "e-1", pointId: "a", checkedInAt: "2026-12-20T00:00:00.000Z" }] } },
  { method: "GET", path: "/v1/v2/auth/status" },
  { method: "POST", path: "/v1/v2/guest/claim", body: { deviceId: "dev-1" } },
];

void test("every /v1/v2 route is rate-limited through EDGE_GUARD before touching CATALOG or USERS", async () => {
  let guardCalls = 0;
  let catalogCalls = 0;
  let usersCalls = 0;
  const guard = {
    idFromName: (name: string) => name as unknown as DurableObjectId,
    get: () => ({
      fetch: () => {
        guardCalls += 1;
        return Promise.resolve(Response.json({ allowed: false, retryAfterSeconds: 30 }));
      },
    }),
  };
  const env = {
    EDGE_GUARD: guard,
    CATALOG: { fetch: () => { catalogCalls += 1; return Promise.resolve(Response.json({})); } },
    USERS: { fetch: () => { usersCalls += 1; return Promise.resolve(Response.json({})); } },
  };
  const app = createWorkerApp({ authenticate: () => Promise.resolve({ ok: true, userId: "u1", userType: "human" } as const) });
  for (const routeCase of V2_ROUTE_CASES) {
    const headers = new Headers({ [GUEST_TOKEN_HEADER]: "token-a" });
    let body: string | undefined;
    if (routeCase.body !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(routeCase.body);
    }
    const response = await app.request(`https://api.test${routeCase.path}`, { method: routeCase.method, headers, body }, env, CTX);
    assert.equal(response.status, 429, `${routeCase.method} ${routeCase.path}`);
    assert.equal(response.headers.get("Retry-After"), "30");
    const payload = await response.json<{ error: Record<string, unknown> }>();
    for (const field of RATE_LIMIT_ENVELOPE_FIELDS) assert.ok(field in payload.error);
  }
  const v2TableEntries = GATEWAY_ROUTES.filter((route) => route.template.startsWith("/v1/v2/"));
  assert.equal(V2_ROUTE_CASES.length, v2TableEntries.length);
  assert.equal(guardCalls, V2_ROUTE_CASES.length);
  assert.equal(catalogCalls, 0);
  assert.equal(usersCalls, 0);
});

void test("rotating guest tokens from the same IP still hit the shared anonymous limit with zero CATALOG calls", async () => {
  const calls: { url: string; method: string }[] = [];
  const { namespace } = fakeGuard(1_800_000_000_000, calls);
  let catalogCalls = 0;
  const env = {
    EDGE_GUARD: namespace,
    ANON_RATE_LIMIT: "1",
    ANON_RATE_LIMIT_WINDOW_SECONDS: "60",
    CATALOG: { fetch: () => { catalogCalls += 1; return Promise.resolve(Response.json({})); } },
  };
  const app = createWorkerApp({ authenticate: ABSENT });
  const ip = "203.0.113.44";
  const warm = await app.request("https://api.test/v1/v2/auth/status", {
    method: "GET",
    headers: { [GUEST_TOKEN_HEADER]: "token-1", "CF-Connecting-IP": ip },
  }, env, CTX);
  assert.equal(warm.status, 200);
  for (const token of ["token-2", "token-3", "token-4"]) {
    const response = await app.request("https://api.test/v1/v2/itinerary/plan", {
      method: "POST",
      headers: { [GUEST_TOKEN_HEADER]: token, "CF-Connecting-IP": ip, "content-type": "application/json" },
      body: JSON.stringify({ pointIds: ["a"] }),
    }, env, CTX);
    assert.equal(response.status, 429);
    assert.ok(Number(response.headers.get("Retry-After")) > 0);
  }
  assert.equal(catalogCalls, 0);
  assert.ok(calls.some((call) => call.url === "https://edge-guard/rate-limit"));
});

void test("anonymous planning bursts hit EdgeGuard 429 with Retry-After and make zero CATALOG calls", async () => {
  const calls: { url: string; method: string }[] = [];
  const { namespace } = fakeGuard(1_800_000_000_000, calls);
  let catalogCalls = 0;
  const env = {
    EDGE_GUARD: namespace,
    ANON_RATE_LIMIT: "1",
    ANON_RATE_LIMIT_WINDOW_SECONDS: "60",
    CATALOG: { fetch: () => { catalogCalls += 1; return Promise.resolve(Response.json({})); } },
  };
  const app = createWorkerApp({ authenticate: ABSENT });
  const headers = { [GUEST_TOKEN_HEADER]: "token-burst", "CF-Connecting-IP": "203.0.113.9", "content-type": "application/json" };
  const prewarm = await app.request("https://api.test/v1/v2/auth/status", { method: "GET", headers }, env, CTX);
  assert.equal(prewarm.status, 200);
  for (let index = 0; index < 3; index += 1) {
    const response = await app.request("https://api.test/v1/v2/itinerary/plan", {
      method: "POST", headers, body: JSON.stringify({ pointIds: ["a"] }),
    }, env, CTX);
    assert.equal(response.status, 429);
    assert.ok(Number(response.headers.get("Retry-After")) > 0);
    const payload = await response.json<{ error: { code: string; retry_after_seconds: number } }>();
    assert.equal(payload.error.code, "rate_limited");
    assert.equal(typeof payload.error.retry_after_seconds, "number");
  }
  assert.equal(catalogCalls, 0);
  assert.ok(calls.some((call) => call.url === "https://edge-guard/rate-limit"));
});
