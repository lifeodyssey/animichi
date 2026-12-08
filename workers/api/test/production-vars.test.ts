import assert from "node:assert/strict";
import test from "node:test";
import { createWorkerApp } from "../src/app.ts";
import { alwaysAllowGuard } from "./doubles/entry-env.ts";
import { nativeAgentReceiver, type NativeAgentCall } from "./doubles/native-agent-receiver.ts";

// The retirement's own nail test (#1975): this is production's environment as
// the wrangler production block declares it after the gate came out — APP_ENV,
// the anonymous switch, its two secrets, the durable guard and the catalog
// binding, and no demo switch of any name. The retired gate failed closed on a missing
// switch, so under it this exact environment answered 403 on every functional
// route; the two requests below must reach their handlers instead. Restoring a
// gate that reads a demo switch here turns this file red.

const CHAT_BODY = JSON.stringify({ messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }] });
const execution = {
  waitUntil(promise: Promise<unknown>) { void promise; },
  passThroughOnException() { return undefined; },
} as ExecutionContext;

function productionEnv(captured: { req?: Request }): never {
  return {
    APP_ENV: "production",
    ANON_ACCESS_ENABLED: "true",
    ANON_ID_SECRET: "fixed-test-hmac-key-0000000000000000",
    TURNSTILE_SECRET: "fixed-test-turnstile-secret-0000000",
    EDGE_GUARD: alwaysAllowGuard,
    CATALOG: {
      fetch: (request: Request) => {
        captured.req = request;
        return Promise.resolve(new Response("cat"));
      },
    },
  } as never;
}

void test("a functional /v1 request reaches its handler in production's own env", async () => {
  const calls: NativeAgentCall[] = [];
  const app = createWorkerApp({
    authenticate: () => Promise.resolve({ ok: true, userId: "owner", userType: "human" }),
    agentTurns: nativeAgentReceiver(calls, () => new Response("tier-chat")),
  });
  const response = await app.request("/v1/chat",
    { method: "POST", headers: { Authorization: "Bearer jwt" }, body: CHAT_BODY },
    productionEnv({}), execution);

  assert.equal(response.status, 200);
  assert.equal(await response.text(), "tier-chat");
  assert.equal(calls.length, 1, "the agent tier answered the turn");
});

void test("a public catalog read reaches the catalog binding in the same env", async () => {
  const captured: { req?: Request } = {};
  const app = createWorkerApp({ agentTurns: nativeAgentReceiver() });
  const response = await app.request("/catalog/public/popular", {}, productionEnv(captured), execution);

  assert.equal(response.status, 200);
  assert.ok(captured.req instanceof Request, "the catalog binding saw the forward");
  assert.equal(await response.text(), "cat");
});

void test("a visitor without an account is asked for the Turnstile challenge, not to sign in", async () => {
  const calls: NativeAgentCall[] = [];
  const app = createWorkerApp({ agentTurns: nativeAgentReceiver(calls) });
  const response = await app.request("/v1/chat", { method: "POST", body: CHAT_BODY }, productionEnv({}), execution);

  assert.equal(response.status, 403);
  assert.match(await response.text(), /turnstile_required/);
  assert.equal(calls.length, 0, "no turn runs before the challenge is solved");
});
