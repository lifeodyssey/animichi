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
 *
 * The four regression pins at the bottom are the Sourcery findings of #2260:
 * anonymous reads meter the connecting IP so dropping the aid cookie cannot
 * reset the allowance; the authenticated verification early return is metered
 * on the caller's READ key; a refused image request (invalid path, a method
 * the arms do not serve, the preflight) spends nothing of the address's real
 * image quota; and read/write windows are disjoint both ways — an
 * exhausted READ window never 429s the same caller's chat turn, and an
 * exhausted WRITE window never 429s the same caller's reads.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createWorkerApp } from "../src/app.ts";
import type { Env } from "../src/env.ts";
import { RATE_LIMIT_ENVELOPE_FIELDS } from "../src/gateway/rate-policy.ts";
import { createTurnstileGate, TURNSTILE_HEADER } from "../src/protect/turnstile.ts";
import { stubCtx } from "./doubles/entry-env.ts";
import { nativeAgentReceiver, type NativeAgentCall } from "./doubles/native-agent-receiver.ts";
import { fakeGuard } from "./doubles/guard-doubles.ts";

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

// ── #2260 regression pins ───────────────────────────────────────────────

/** The upstream origin as a join, so no test file holds the callable URL. */
function upstreamImageOrigin(): string {
  return ["https://image.anitabi", "cn"].join(".");
}

void test("anonymous transcript reads meter the IP: dropping the aid cookie cannot reset the allowance", async () => {
  const calls: NativeAgentCall[] = [];
  const app = createWorkerApp({
    authenticate: () => Promise.resolve({ ok: false, reason: "absent" } as const),
    turnstileGate: createTurnstileGate({
      fetchImpl: () => Promise.resolve(Response.json({ success: true, "error-codes": [] })),
    }),
    agentTurns: nativeAgentReceiver(calls),
  });
  const env = {
    ANON_ACCESS_ENABLED: "true",
    ANON_ID_SECRET: "fixed-test-hmac-key-0000000000000000",
    TURNSTILE_SECRET: "fixed-test-turnstile-secret-0000000",
    RATE_LIMITER: thresholdLimiter(THRESHOLD),
  } as unknown as Env;

  // Every request OMITS the aid cookie: each one mints a fresh anonymous
  // identity, so a per-identity allowance would reset every time. The pass is
  // satisfied because the solve token succeeds for whatever identity is asked.
  const responses: Response[] = [];
  for (let i = 0; i < BURST; i += 1) {
    const req = new Request(`${ORIGIN}/v1/conversations/s-42/messages`, {
      headers: { ...CLIENT_IP, [TURNSTILE_HEADER]: "solved-token" },
    });
    responses.push(await app.fetch(req, env, stubCtx));
  }
  const limited = responses.filter((res) => res.status === 429);
  assert.equal(limited.length, BURST - THRESHOLD, "the connecting IP bounds cookieless anonymous reads");
  assert.equal(calls.length, THRESHOLD, "and only the allowed requests reach the tier");
  await assertRateLimitedEnvelope(limited[0]);
});

void test("authenticated POST /v1/turnstile/verify bursts are metered before the 204 early return", async () => {
  const app = createWorkerApp({
    authenticate: () => Promise.resolve({ ok: true, userId: "u1", userType: "human" } as const),
  });
  const env = { RATE_LIMITER: thresholdLimiter(THRESHOLD) } as unknown as Env;

  const responses: Response[] = [];
  for (let i = 0; i < BURST; i += 1) {
    responses.push(await app.fetch(new Request(`${ORIGIN}/v1/turnstile/verify`, { method: "POST", headers: AUTH_HEADERS }), env, stubCtx));
  }
  const limited = responses.filter((res) => res.status === 429);
  assert.equal(limited.length, BURST - THRESHOLD, "an authenticated caller cannot hammer verification unmetered");
  const early = responses.filter((res) => res.status === 204);
  assert.equal(early.length, THRESHOLD);
  await assertRateLimitedEnvelope(limited[0]);
});

void test("invalid or refused /img requests spend none of the address's real image quota", async (t) => {
  let outboundImageFetches = 0;
  t.mock.method(globalThis, "fetch", (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    assert.equal(url.startsWith(`${upstreamImageOrigin()}/`), true);
    outboundImageFetches += 1;
    return Promise.resolve(new Response("jpeg-bytes", { status: 200, headers: { "Content-Type": "image/jpeg" } }));
  });
  const previousCaches = (globalThis as { caches?: unknown }).caches;
  (globalThis as { caches?: unknown }).caches = { default: stubCache() };
  t.after(() => { (globalThis as { caches?: unknown }).caches = previousCaches; });

  const app = createWorkerApp({});
  // Exactly five slots on the shared key: five VALID image reads below must
  // consume them all, so any quota the junk requests had stolen would show as
  // a 429 before the fifth valid read.
  const env = { RATE_LIMITER: thresholdLimiter(THRESHOLD) } as unknown as Env;
  const junk: readonly (readonly [method: string, path: string])[] = [
    ["OPTIONS", "/img/a.jpg?plan=h160"],
    ["POST", "/img/a.jpg?plan=h160"],
    ["DELETE", "/img/a.jpg?plan=h160"],
    ["GET", "/img/"],
    ["GET", "/img/../a.jpg"],
    ["GET", "/img/docs"],
    ["GET", "/img/docs/"],
  ];
  for (let round = 0; round < 3; round += 1) {
    for (const [method, path] of junk) {
      const res = await app.fetch(new Request(`${ORIGIN}${path}`, { method, headers: CLIENT_IP }), env, stubCtx);
      assert.notEqual(res.status, 429, `junk ${method} ${path} must neither be limited nor spend the quota`);
    }
  }
  for (let i = 0; i < THRESHOLD; i += 1) {
    const res = await app.fetch(new Request(`${ORIGIN}/img/real-${String(i)}.jpg?plan=h360`, { headers: CLIENT_IP }), env, stubCtx);
    assert.equal(res.status, 200, `valid image read ${String(i)} still has its quota after ${String(3 * junk.length)} junk requests`);
  }
  assert.equal(outboundImageFetches, THRESHOLD, "every valid read reached the origin; none of the junk did");
  const sixth = await app.fetch(new Request(`${ORIGIN}/img/real-6.jpg?plan=h360`, { headers: CLIENT_IP }), env, stubCtx);
  assert.equal(sixth.status, 429, "and the quota is genuinely exhausted by the valid reads");
});

void test("an exhausted read window never 429s the same caller's chat turn", async () => {
  const calls: NativeAgentCall[] = [];
  const app = createWorkerApp({
    authenticate: () => Promise.resolve({ ok: true, userId: "u1", userType: "human" } as const),
    agentTurns: nativeAgentReceiver(calls),
  });
  // A real EDGE_GUARD double with a fixed clock: the chat turn is durable, so
  // without it the turn would die at `edge_guard_binding_missing` (503) before
  // reaching the tier — which is exactly what a 429-vs-notEqual check cannot
  // tell apart. The guard's own 20/60 window never throttles this test.
  const env = {
    RATE_LIMITER: thresholdLimiter(THRESHOLD),
    EDGE_GUARD: fakeGuard(Date.UTC(2026, 11, 21)).namespace,
  } as unknown as Env;

  // Flood the read window dry, one request past the threshold.
  for (let i = 0; i <= THRESHOLD; i += 1) {
    await app.fetch(new Request(`${ORIGIN}/v1/conversations`, { headers: AUTH_HEADERS }), env, stubCtx);
  }
  const floodedRead = await app.fetch(new Request(`${ORIGIN}/v1/conversations`, { headers: AUTH_HEADERS }), env, stubCtx);
  assert.equal(floodedRead.status, 429, "the read window is genuinely exhausted");
  // The chat turn meters the WRITE window (`authed:`), disjoint from the read
  // window (`authed-read:`) by construction: the read flood must not deny it.
  const chat = await app.fetch(new Request(`${ORIGIN}/v1/chat`, { method: "POST", headers: AUTH_HEADERS }), env, stubCtx);
  assert.equal(chat.status, 200, "wrangler.toml's promise: paging history never 429s an unrelated chat turn");
  assert.ok(
    calls.some((call) => call.handler === "chat" && call.identity.userId === "u1"),
    "the chat turn actually reached the tier",
  );
});

void test("an exhausted write window never 429s the same caller's reads", async () => {
  const calls: NativeAgentCall[] = [];
  const app = createWorkerApp({
    authenticate: () => Promise.resolve({ ok: true, userId: "u1", userType: "human" } as const),
    agentTurns: nativeAgentReceiver(calls),
  });
  const usersCalls: number[] = [];
  const env = {
    RATE_LIMITER: thresholdLimiter(THRESHOLD),
    EDGE_GUARD: fakeGuard(Date.UTC(2026, 11, 21)).namespace,
    USERS: {
      fetch: () => {
        usersCalls.push(1);
        return Promise.resolve(Response.json({ routes: [] }));
      },
    },
  } as unknown as Env;

  // Flood the WRITE window dry with chat turns: the coarse wall denies the
  // turn once its 5 slots are spent, one past the threshold.
  for (let i = 0; i <= THRESHOLD; i += 1) {
    await app.fetch(new Request(`${ORIGIN}/v1/chat`, { method: "POST", headers: AUTH_HEADERS }), env, stubCtx);
  }
  const floodedChat = await app.fetch(new Request(`${ORIGIN}/v1/chat`, { method: "POST", headers: AUTH_HEADERS }), env, stubCtx);
  assert.equal(floodedChat.status, 429, "the write window is genuinely exhausted");
  // The reads meter the READ window (`authed-read:`), disjoint from the write
  // window by construction: the write flood must not deny them.
  const list = await app.fetch(new Request(`${ORIGIN}/v1/conversations`, { headers: AUTH_HEADERS }), env, stubCtx);
  assert.equal(list.status, 200, "the conversation index survives the write flood");
  const users = await app.fetch(new Request(`${ORIGIN}/v1/users/saved-routes`, { headers: AUTH_HEADERS }), env, stubCtx);
  assert.equal(users.status, 200, "the users read survives the write flood");
  assert.ok(usersCalls.length > 0, "the users read actually reached the binding");
});

// ── r1 follow-up regression pins ────────────────────────────────────────

void test("anonymous reads without CF-Connecting-IP share one fallback bucket: dropping the aid cookie cannot multiply it", async () => {
  const calls: NativeAgentCall[] = [];
  const app = createWorkerApp({
    authenticate: () => Promise.resolve({ ok: false, reason: "absent" } as const),
    turnstileGate: createTurnstileGate({
      fetchImpl: () => Promise.resolve(Response.json({ success: true, "error-codes": [] })),
    }),
    agentTurns: nativeAgentReceiver(calls),
  });
  const baseEnv = {
    ANON_ACCESS_ENABLED: "true",
    ANON_ID_SECRET: "fixed-test-hmac-key-0000000000000000",
    TURNSTILE_SECRET: "fixed-test-turnstile-secret-0000000",
  };

  for (const path of ["/v1/conversations/s-42/messages", "/v1/conversations/s-42/stream"]) {
    // Each path gets a FRESH limiter window: this is a per-path behavior pin,
    // not a cross-path budget-sharing pin.
    const env = { ...baseEnv, RATE_LIMITER: thresholdLimiter(THRESHOLD) } as unknown as Env;
    calls.length = 0;
    const responses: Response[] = [];
    // No CF-Connecting-IP, no aid cookie, ever: every request mints a fresh
    // anonymous identity, so only a shared fallback bucket can bound this.
    for (let i = 0; i < BURST; i += 1) {
      responses.push(await app.fetch(
        new Request(`${ORIGIN}${path}`, { headers: { [TURNSTILE_HEADER]: "solved-token" } }), env, stubCtx));
    }
    const limited = responses.filter((res) => res.status === 429);
    assert.equal(limited.length, BURST - THRESHOLD, `${path}: cookieless no-IP reads must exhaust the shared fallback bucket`);
    assert.equal(calls.length, THRESHOLD, `${path}: only the allowed requests reach the tier`);
    await assertRateLimitedEnvelope(limited[0]);
  }
});

void test("an edge-cache hit serves /img/* without spending the image quota", async (t) => {
  let outboundImageFetches = 0;
  t.mock.method(globalThis, "fetch", () => {
    outboundImageFetches += 1;
    return Promise.resolve(new Response("jpeg-bytes", { status: 200, headers: { "Content-Type": "image/jpeg" } }));
  });
  const memory = new Map<string, Response>();
  const previousCaches = (globalThis as { caches?: unknown }).caches;
  (globalThis as { caches?: unknown }).caches = {
    default: {
      match: (key: Request) => Promise.resolve(memory.get(key.url)?.clone()),
      put: (key: Request, value: Response) => {
        memory.set(key.url, value.clone());
        return Promise.resolve();
      },
      delete: () => Promise.resolve(false),
    },
  };
  t.after(() => { (globalThis as { caches?: unknown }).caches = previousCaches; });

  const app = createWorkerApp({});
  const env = { RATE_LIMITER: thresholdLimiter(THRESHOLD) } as unknown as Env;
  const path = "/img/warm-me.jpg?plan=h360";
  // The first read is a miss: it fetches the origin once and warms the cache.
  const first = await app.fetch(new Request(`${ORIGIN}${path}`, { headers: CLIENT_IP }), env, stubCtx);
  assert.equal(first.status, 200);
  assert.equal(outboundImageFetches, 1);
  // Every following HIT — far past the 5-slot threshold — answers 200 without
  // spending a single quota slot, because the damper only runs on misses.
  for (let i = 0; i < BURST; i += 1) {
    const hit = await app.fetch(new Request(`${ORIGIN}${path}`, { headers: CLIENT_IP }), env, stubCtx);
    assert.equal(hit.status, 200, `cache hit ${String(i)} must not be limited`);
  }
  assert.equal(outboundImageFetches, 1, "no hit ever reached the origin");
});

void test("a missing or disallowed ?plan= answers 400 without spending the image quota", async (t) => {
  t.mock.method(globalThis, "fetch", () =>
    Promise.resolve(new Response("jpeg-bytes", { status: 200, headers: { "Content-Type": "image/jpeg" } })),
  );
  const previousCaches = (globalThis as { caches?: unknown }).caches;
  (globalThis as { caches?: unknown }).caches = { default: stubCache() };
  t.after(() => { (globalThis as { caches?: unknown }).caches = previousCaches; });

  const app = createWorkerApp({});
  const env = { RATE_LIMITER: thresholdLimiter(THRESHOLD) } as unknown as Env;
  // Hammer the two plan-refused shapes far past the threshold: all 400, none 429.
  for (let i = 0; i < BURST; i += 1) {
    const noPlan = await app.fetch(new Request(`${ORIGIN}/img/a.jpg`, { headers: CLIENT_IP }), env, stubCtx);
    assert.equal(noPlan.status, 400);
    const badPlan = await app.fetch(new Request(`${ORIGIN}/img/a.jpg?plan=full`, { headers: CLIENT_IP }), env, stubCtx);
    assert.equal(badPlan.status, 400);
  }
  // The quota is genuinely untouched: the full allowance of valid reads answers 200.
  for (let i = 0; i < THRESHOLD; i += 1) {
    const valid = await app.fetch(new Request(`${ORIGIN}/img/plan-ok-${String(i)}.jpg?plan=h160`, { headers: CLIENT_IP }), env, stubCtx);
    assert.equal(valid.status, 200, `valid read ${String(i)} kept its quota after ${String(BURST * 2)} plan refusals`);
  }
});

void test("an exhausted image miss quota never 429s the same IP's catalog, verification or anonymous conversation reads", async (t) => {
  t.mock.method(globalThis, "fetch", () =>
    Promise.resolve(new Response("jpeg-bytes", { status: 200, headers: { "Content-Type": "image/jpeg" } })),
  );
  const previousCaches = (globalThis as { caches?: unknown }).caches;
  (globalThis as { caches?: unknown }).caches = { default: stubCache() };
  t.after(() => { (globalThis as { caches?: unknown }).caches = previousCaches; });

  const catalogCalls: number[] = [];
  const calls: NativeAgentCall[] = [];
  const app = createWorkerApp({
    authenticate: () => Promise.resolve({ ok: false, reason: "absent" } as const),
    turnstileGate: createTurnstileGate({
      fetchImpl: () => Promise.resolve(Response.json({ success: true, "error-codes": [] })),
    }),
    agentTurns: nativeAgentReceiver(calls),
  });
  const env = {
    ANON_ACCESS_ENABLED: "true",
    ANON_ID_SECRET: "fixed-test-hmac-key-0000000000000000",
    TURNSTILE_SECRET: "fixed-test-turnstile-secret-0000000",
    RATE_LIMITER: thresholdLimiter(THRESHOLD),
    CATALOG: {
      fetch: () => {
        catalogCalls.push(1);
        return Promise.resolve(Response.json({ rows: [] }));
      },
    },
  } as unknown as Env;

  // Flood the image MISS quota dry (the cache stub never hits): one past the threshold.
  for (let i = 0; i <= THRESHOLD; i += 1) {
    await app.fetch(new Request(`${ORIGIN}/img/flood-${String(i)}.jpg?plan=h360`, { headers: CLIENT_IP }), env, stubCtx);
  }
  const floodedImage = await app.fetch(new Request(`${ORIGIN}/img/flood-last.jpg?plan=h360`, { headers: CLIENT_IP }), env, stubCtx);
  assert.equal(floodedImage.status, 429, "the image miss quota is genuinely exhausted");
  // The image family is isolated: the public catalog read, anonymous
  // verification and the anonymous transcript read all ride the shared
  // public-read key, untouched by the image flood.
  const catalog = await app.fetch(new Request(`${ORIGIN}/catalog/public/popular`, { headers: CLIENT_IP }), env, stubCtx);
  assert.equal(catalog.status, 200, "the catalog read survives the image flood");
  const verify = await app.fetch(
    new Request(`${ORIGIN}/v1/turnstile/verify`, { method: "POST", headers: { ...CLIENT_IP, [TURNSTILE_HEADER]: "solved-token" } }),
    env, stubCtx);
  assert.notEqual(verify.status, 429, "anonymous verification survives the image flood");
  const transcript = await app.fetch(
    new Request(`${ORIGIN}/v1/conversations/s-42/messages`, { headers: { ...CLIENT_IP, [TURNSTILE_HEADER]: "solved-token" } }),
    env, stubCtx);
  assert.notEqual(transcript.status, 429, "the anonymous transcript read survives the image flood");
  assert.ok(catalogCalls.length > 0, "the catalog read actually reached the binding");
});
