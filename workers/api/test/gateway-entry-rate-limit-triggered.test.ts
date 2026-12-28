/**
 * SUT: the API Worker's request gateway, entered as the Worker is entered. This
 * file pins the `rate_limit_triggered` field of the completion record
 * (`edge_gateway_request`): true ONLY when the edge's own burst limiter wrote
 * the answer — the typed `rate_limited` 429 — and false for every other
 * completion, including an upstream quota 429 the gateway merely forwarded,
 * which is exactly the false positive the observability contract exists to
 * prevent.
 *
 * test-type: characterization
 */
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { edgeRateLimited } from "../src/gateway/request-record.ts";
import { rateLimitedResponse } from "../src/gateway/responses.ts";
import { ADMITTED, entrySeam, HUMAN } from "./doubles/entry-seam.ts";
import { LIMITED, UNLIMITED } from "./doubles/entry-seam-limiters.ts";

interface Completion {
  readonly event: string;
  readonly status: number;
  readonly rate_limit_triggered: boolean;
}

function warnings(t: TestContext): string[] {
  const lines: string[] = [];
  t.mock.method(console, "warn", (line: unknown) => { lines.push(String(line)); });
  return lines;
}

function completions(lines: readonly string[]): Completion[] {
  return lines
    .map((line) => JSON.parse(line) as Completion & { event: string })
    .filter((record) => record.event === "edge_gateway_request");
}

/** The one completion record of the case's single request. */
function completion(lines: readonly string[]): Completion {
  const found = completions(lines);
  assert.equal(found.length, 1);
  const [record] = found;
  assert.ok(record !== undefined);
  return record;
}

void test("the durable limiter's own 429 records rate_limit_triggered true", async (t) => {
  const lines = warnings(t);
  const seam = entrySeam(t, LIMITED);
  const response = await seam.send("POST", "/v1/chat", HUMAN, "x");
  assert.equal(response.status, 429);
  assert.deepEqual(completion(lines).rate_limit_triggered, true);
});

void test("the coarse damper's own 429 records rate_limit_triggered true", async (t) => {
  const lines = warnings(t);
  const seam = entrySeam(t, { coarse: 0, durable: Number.POSITIVE_INFINITY });
  const response = await seam.send("GET", "/catalog/public/popular", ADMITTED);
  assert.equal(response.status, 429);
  assert.deepEqual(completion(lines).rate_limit_triggered, true);
});

void test("an upstream quota 429 the gateway forwards records rate_limit_triggered false", async (t) => {
  const lines = warnings(t);
  const seam = entrySeam(t, UNLIMITED, {}, {
    agentTurns: {
      chat: () => Promise.resolve(Response.json({ error: { code: "quota_messages_exceeded" } }, { status: 429 })),
      probe: () => Promise.resolve(new Response(null, { status: 500 })),
      list: () => Promise.resolve(new Response(null, { status: 500 })),
      transcript: () => Promise.resolve(new Response(null, { status: 500 })),
      stream: () => Promise.resolve(new Response(null, { status: 500 })),
    },
  });
  const response = await seam.send("POST", "/v1/chat", HUMAN, "x");
  assert.equal(response.status, 429);
  assert.deepEqual(completion(lines).rate_limit_triggered, false);
});

void test("a served 200 records rate_limit_triggered false", async (t) => {
  const lines = warnings(t);
  const seam = entrySeam(t, UNLIMITED);
  await seam.send("POST", "/v1/chat", HUMAN, "x");
  assert.deepEqual(completion(lines).rate_limit_triggered, false);
});

void test("a durable-outage 503 is not the limiter triggering", async (t) => {
  const lines = warnings(t);
  const seam = entrySeam(t, { coarse: Number.POSITIVE_INFINITY, durable: "down" });
  const response = await seam.send("POST", "/v1/chat", HUMAN, "x");
  assert.equal(response.status, 503);
  assert.deepEqual(completion(lines).rate_limit_triggered, false);
});

void test("edgeRateLimited pins the exact envelope boundary", async () => {
  assert.equal(await edgeRateLimited(rateLimitedResponse(17)), true);
  assert.equal(await edgeRateLimited(new Response(JSON.stringify({ error: { code: "rate_limited" } }), { status: 200 })), false);
  assert.equal(await edgeRateLimited(new Response(JSON.stringify({ error: { code: "quota_messages_exceeded" } }), { status: 429 })), false);
  assert.equal(await edgeRateLimited(new Response("not json", { status: 429 })), false);
  assert.equal(await edgeRateLimited(new Response(JSON.stringify({ error: null }), { status: 429 })), false);
  assert.equal(await edgeRateLimited(null), false);
});

void test("the typed answer's body is never consumed by the record", async (t) => {
  const lines = warnings(t);
  void lines;
  const seam = entrySeam(t, LIMITED);
  const response = await seam.send("POST", "/v1/chat", HUMAN, "x");
  const body: { error: { code: string; retry_after_seconds: number } } = await response.json();
  assert.equal(body.error.code, "rate_limited");
  assert.equal(typeof body.error.retry_after_seconds, "number");
});
