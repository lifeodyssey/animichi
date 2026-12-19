/**
 * SUT: the API Worker's request gateway (`createWorkerApp`), verifying coarse
 * native rate limiting (`env.RATE_LIMITER`) on `/img/*`, `/v1/turnstile/verify`,
 * `GET /v1/conversations*`, and `GET /v1/users/saved-routes`.
 *
 * Each burst test stubs `env.RATE_LIMITER` to allow 5 requests per key and sends
 * 25 sequential requests, asserting 20 HTTP 429 responses carrying `Retry-After`
 * and the typed rate-limit JSON fields while capping outbound fetches,
 * Turnstile `siteverify` calls, and backend reads at 5. A separate test verifies
 * fail-open behavior when `env.RATE_LIMITER` throws.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createWorkerApp } from "../src/app.ts";
import type { Env } from "../src/env.ts";
import { RATE_LIMIT_ENVELOPE_FIELDS } from "../src/gateway/rate-policy.ts";
import { createTurnstileGate, TURNSTILE_HEADER } from "../src/protect/turnstile.ts";
import { stubCtx } from "./doubles/entry-env.ts";
import { nativeAgentReceiver, type NativeAgentCall } from "./doubles/native-agent-receiver.ts";

const ORIGIN = "https://api.animichi.test";
const BURST = 25;
const THRESHOLD = 5;
const CLIENT_IP = { "CF-Connecting-IP": "203.0.113.42" };
const AUTH_HEADERS = { Authorization: "Bearer jwt", ...CLIENT_IP };

function thresholdLimiter(limit: number): RateLimit {
  const counts = new Map<string, number>();
  return {
    limit: ({ key }) => {
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      return Promise.resolve({ success: next <= limit });
    },
  };
}

function throwingLimiter(): RateLimit {
  return { limit: () => Promise.reject(new Error("native rate limiter outage")) };
}

function stubCache(): Cache {
  return {
    match: () => Promise.resolve(undefined),
    put: () => Promise.resolve(),
    delete: () => Promise.resolve(false),
  };
}

async function assertRateLimitedEnvelope(response: Response | undefined): Promise<void> {
  assert.ok(response);
  assert.equal(response.status, 429);
  assert.ok(Number(response.headers.get("Retry-After")) > 0);
  const body = await response.json<{ error: Record<string, unknown> }>();
  for (const field of RATE_LIMIT_ENVELOPE_FIELDS) {
    assert.ok(field in body.error, `missing rate-limit field ${field}`);
  }
}

void test("GET /img/* caps cache-busting bursts at 5 outbound image.anitabi.cn fetches", async (t) => {
  let outboundImageFetches = 0;
  t.mock.method(globalThis, "fetch", (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    assert.equal(url.startsWith("https://image.anitabi.cn/"), true);
    outboundImageFetches += 1;
    return Promise.resolve(new Response("jpeg-bytes", { status: 200, headers: { "Content-Type": "image/jpeg" } }));
  });
  const previousCaches = (globalThis as { caches?: unknown }).caches;
  (globalThis as { caches?: unknown }).caches = { default: stubCache() };
  t.after(() => { (globalThis as { caches?: unknown }).caches = previousCaches; });

  const app = createWorkerApp({});
  const env = { RATE_LIMITER: thresholdLimiter(THRESHOLD) } as unknown as Env;
  const responses: Response[] = [];
  for (let i = 0; i < BURST; i += 1) {
    const req = new Request(`${ORIGIN}/img/cache-miss-${String(i)}.jpg?plan=h360`, { headers: CLIENT_IP });
    responses.push(await app.fetch(req, env, stubCtx));
  }
  const limited = responses.filter((res) => res.status === 429);
  assert.equal(limited.length, BURST - THRESHOLD);
  assert.equal(outboundImageFetches, THRESHOLD);
  await assertRateLimitedEnvelope(limited[0]);
});

void test("POST /v1/turnstile/verify caps bursts at 5 outbound siteverify calls", async () => {
  let siteverifyCalls = 0;
  const turnstileGate = createTurnstileGate({
    fetchImpl: () => {
      siteverifyCalls += 1;
      return Promise.resolve(Response.json({ success: false, "error-codes": ["invalid-input-response"] }));
    },
  });
  const app = createWorkerApp({
    authenticate: () => Promise.resolve({ ok: false, reason: "absent" } as const),
    turnstileGate,
  });
  const env = {
    ANON_ACCESS_ENABLED: "true",
    ANON_ID_SECRET: "fixed-test-hmac-key-0000000000000000",
    TURNSTILE_SECRET: "fixed-test-turnstile-secret-0000000",
    RATE_LIMITER: thresholdLimiter(THRESHOLD),
  } as unknown as Env;

  const responses: Response[] = [];
  for (let i = 0; i < BURST; i += 1) {
    const req = new Request(`${ORIGIN}/v1/turnstile/verify`, {
      method: "POST",
      headers: { ...CLIENT_IP, [TURNSTILE_HEADER]: `dummy-token-${String(i)}` },
    });
    responses.push(await app.fetch(req, env, stubCtx));
  }
  const limited = responses.filter((res) => res.status === 429);
  assert.equal(limited.length, BURST - THRESHOLD);
  assert.equal(siteverifyCalls, THRESHOLD);
  await assertRateLimitedEnvelope(limited[0]);
});

for (const path of ["/v1/conversations", "/v1/conversations/s-42/messages", "/v1/conversations/s-42/stream"]) {
  void test(`GET ${path} caps authenticated read bursts at 5 downstream calls`, async () => {
    const calls: NativeAgentCall[] = [];
    const app = createWorkerApp({
      authenticate: () => Promise.resolve({ ok: true, userId: "u1", userType: "human" } as const),
      agentTurns: nativeAgentReceiver(calls),
    });
    const env = { RATE_LIMITER: thresholdLimiter(THRESHOLD) } as unknown as Env;

    const responses: Response[] = [];
    for (let i = 0; i < BURST; i += 1) {
      const req = new Request(`${ORIGIN}${path}`, { headers: AUTH_HEADERS });
      responses.push(await app.fetch(req, env, stubCtx));
    }
    const limited = responses.filter((res) => res.status === 429);
    assert.equal(limited.length, BURST - THRESHOLD);
    assert.equal(calls.length, THRESHOLD);
    await assertRateLimitedEnvelope(limited[0]);
  });
}

void test("GET /v1/users/saved-routes caps authenticated read bursts at 5 users binding calls", async () => {
  let usersCalls = 0;
  const app = createWorkerApp({
    authenticate: () => Promise.resolve({ ok: true, userId: "u1", userType: "human" } as const),
  });
  const env = {
    RATE_LIMITER: thresholdLimiter(THRESHOLD),
    USERS: {
      fetch: () => {
        usersCalls += 1;
        return Promise.resolve(Response.json({ routes: [] }));
      },
    },
  } as unknown as Env;

  const responses: Response[] = [];
  for (let i = 0; i < BURST; i += 1) {
    const req = new Request(`${ORIGIN}/v1/users/saved-routes`, { headers: AUTH_HEADERS });
    responses.push(await app.fetch(req, env, stubCtx));
  }
  const limited = responses.filter((res) => res.status === 429);
  assert.equal(limited.length, BURST - THRESHOLD);
  assert.equal(usersCalls, THRESHOLD);
  await assertRateLimitedEnvelope(limited[0]);
});

void test("reclassified native read routes fail open instead of 500 when RATE_LIMITER throws", async (t) => {
  t.mock.method(globalThis, "fetch", () =>
    Promise.resolve(new Response("jpeg-bytes", { status: 200, headers: { "Content-Type": "image/jpeg" } })),
  );
  const previousCaches = (globalThis as { caches?: unknown }).caches;
  (globalThis as { caches?: unknown }).caches = { default: stubCache() };
  t.after(() => { (globalThis as { caches?: unknown }).caches = previousCaches; });

  const app = createWorkerApp({
    authenticate: () => Promise.resolve({ ok: true, userId: "u1", userType: "human" } as const),
    agentTurns: nativeAgentReceiver(),
  });
  const env = {
    RATE_LIMITER: throwingLimiter(),
    USERS: { fetch: () => Promise.resolve(Response.json({ routes: [] })) },
  } as unknown as Env;

  const img = await app.fetch(new Request(`${ORIGIN}/img/open.jpg?plan=h360`, { headers: CLIENT_IP }), env, stubCtx);
  const conv = await app.fetch(new Request(`${ORIGIN}/v1/conversations`, { headers: AUTH_HEADERS }), env, stubCtx);
  const users = await app.fetch(new Request(`${ORIGIN}/v1/users/saved-routes`, { headers: AUTH_HEADERS }), env, stubCtx);
  assert.equal(img.status, 200);
  assert.equal(conv.status, 200);
  assert.equal(users.status, 200);
});
