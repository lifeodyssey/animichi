import test from "node:test";
import assert from "node:assert/strict";
import { createWorkerApp } from "../src/app.ts";
import { nativeAgentReceiver } from "./doubles/native-agent-receiver.ts";
import { fakeGuard } from "./doubles/guard-doubles.ts";
import { stubCtx } from "./doubles/entry-env.ts";

// AC2 (#680): users mutations, Chat, BYOK and other expensive operations are
// NO LONGER bypassed by routing order, encoding, a trailing slash, or another
// isolate. These are real composed-app regressions, not pure-function checks.
//
// #1605 removed the container forward that used to answer the encoded and
// trailing-slash variants: the tier policy matches exactly, so those variants
// are not routes at all. The two cases below assert that stronger end state —
// no second entrance into the tier, and the real route's window untouched by
// the attempt.

const NOW = Date.UTC(2026, 7, 5, 12, 0, 0);

function env(guard: unknown, extra: Record<string, unknown> = {}) {
  return {
    AUTH_RATE_LIMIT: "1",
    AUTH_RATE_LIMIT_WINDOW_SECONDS: "60",
    EDGE_GUARD: guard,
    USERS: { fetch: () => Promise.resolve(new Response("users")) },
    ...extra,
  } as never;
}

function authedApp() {
  return createWorkerApp({ agentTurns: nativeAgentReceiver(), authenticate: () => Promise.resolve({ ok: true, userId: "u1", userType: "human" } as const) });
}

const POST = { method: "POST", headers: { Authorization: "Bearer jwt" } };

void test("a trailing slash on /v1/chat is not a second entrance to the turn", async () => {
  const app = authedApp();
  const guard = fakeGuard(NOW);
  const e = env(guard.namespace);
  assert.equal((await app.request("/v1/chat", POST, e, stubCtx)).status, 200);
  const spent = guard.calls.length;
  const res = await app.request("/v1/chat/", POST, e, stubCtx);
  assert.equal(res.status, 404, "a trailing slash is not a route the tier serves");
  assert.equal(guard.calls.length, spent, "and it must not even reach the limiter");
});

void test("percent-encoding /v1/byok/ is not a second entrance to the probe", async () => {
  const app = authedApp();
  const guard = fakeGuard(NOW);
  const e = env(guard.namespace);
  assert.equal((await app.request("/v1/byok/probe", POST, e, stubCtx)).status, 200);
  const spent = guard.calls.length;
  const res = await app.request("/v1/%62yok/probe", POST, e, stubCtx);
  assert.equal(res.status, 404, "the encoded path is not a route the tier serves");
  assert.equal(guard.calls.length, spent, "and it must not even reach the limiter");
});

void test("routing order does not matter: chat then byok shares one identity's window", async () => {
  const app = authedApp();
  const e = env(fakeGuard(NOW).namespace);
  assert.equal((await app.request("/v1/chat", POST, e, stubCtx)).status, 200);
  const res = await app.request("/v1/byok/probe", POST, e, stubCtx);
  assert.equal(res.status, 429, "BYOK after chat must count against the same identity");
});

void test("a users mutation is not bypassed by a trailing slash", async () => {
  const app = authedApp();
  const guard = fakeGuard(NOW);
  const e = env(guard.namespace);
  const post = { method: "POST", headers: { Authorization: "Bearer jwt" } };
  assert.equal((await app.request("/v1/users/saved-routes", post, e, stubCtx)).status, 200);
  const spent = guard.calls.length;
  const res = await app.request("/v1/users/saved-routes/", post, e, stubCtx);
  assert.equal(res.status, 404, "a trailing slash is not a users route");
  assert.equal(guard.calls.length, spent, "and it must not even reach the limiter");
});

void test("a users mutation is not bypassed by the GET read path's order", async () => {
  const app = authedApp();
  const e = env(fakeGuard(NOW).namespace);
  const get = { method: "GET", headers: { Authorization: "Bearer jwt" } };
  // Reads are unmanaged (never spend the window), so several GETs then a
  // single mutation must still consume exactly one slot — not zero (bypass)
  // and not more (overcount).
  await app.request("/v1/users/saved-routes", get, e, stubCtx);
  await app.request("/v1/users/saved-routes", get, e, stubCtx);
  const mutation = await app.request("/v1/users/saved-routes", POST, e, stubCtx);
  assert.equal(mutation.status, 200, "reads never spend the mutation window");
  const second = await app.request("/v1/users/saved-routes", POST, e, stubCtx);
  assert.equal(second.status, 429, "the second mutation after reads is still limited");
});

void test("another isolate cannot reset an identity's spent window", async () => {
  // Sharing one guard double models the single durable authority: a second
  // app instance (another isolate) sees the first's spent window, so it
  // cannot bypass by re-entering the limiter fresh.
  const guard = fakeGuard(NOW).namespace;
  const e = env(guard);
  const appA = authedApp();
  const appB = authedApp();
  assert.equal((await appA.request("/v1/chat", POST, e, stubCtx)).status, 200);
  const res = await appB.request("/v1/chat", POST, e, stubCtx);
  assert.equal(res.status, 429, "isolate B must see isolate A's spent window");
});

// AC2 (review REJECT #680): the AUTH cost path previously consulted only
// isAuthRateLimited (which matched /v1/chat + /v1/byok/*), leaving an
// authenticated /v1 class outside that list unguarded. #1604 deleted the
// photo-search routes — the class this case used to probe — so the surviving
// non-chat/BYOK durable class is session adoption: it is guarded only because
// its route-table entry names the durable fail-closed cell, which is the
// property under test.

void test("authenticated POST /v1/sessions/adopt is guarded by the policy path", async () => {
  const app = authedApp();
  const guard = fakeGuard(NOW);
  const e = env(guard.namespace);
  assert.equal((await app.request("/v1/sessions/adopt", POST, e, stubCtx)).status, 200);
  const second = await app.request("/v1/sessions/adopt", POST, e, stubCtx);
  assert.equal(second.status, 429, "an authenticated adoption must spend the identity's durable window");
  assert.ok(guard.calls.some((c) => c.method === "POST"), "the durable guard seam must be consulted");
});

void test("an authenticated GET conversation read stays unmanaged (never spends the window)", async () => {
  const app = authedApp();
  const e = env(fakeGuard(NOW).namespace);
  const get = { method: "GET", headers: { Authorization: "Bearer jwt" } };
  // Both surviving reads: the conversation index (Card E #1317) and a
  // transcript. #1605 deleted the container's `/v1/conversations/{id}` detail
  // route this case used to page through, so the pinned property is that the
  // reads the tier DOES serve never consume a window slot.
  await app.request("/v1/conversations", get, e, stubCtx);
  await app.request("/v1/conversations/conv-123/messages", get, e, stubCtx);
  const res = await app.request("/v1/conversations/conv-123/messages", get, e, stubCtx);
  assert.equal(res.status, 200, "reads are unmanaged and must never consume a window slot");
});
