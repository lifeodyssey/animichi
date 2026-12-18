/**
 * SUT: the API Worker's request gateway, entered as the Worker is entered, on the public popularity
 * read (`GET /catalog/public/popular`). On staging (`APP_ENV === "staging"`), the gateway appends
 * its own `Server-Timing` segments (`edge-rate-limit`, `edge-catalog`, `edge-total`) beside
 * catalog's `db-connect`, `db-query` and `total`, as metric names and milliseconds only. On
 * production and every other environment the gateway writes no `Server-Timing` of its own.
 *
 * test-type: unit
 */
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { Env } from "../src/env.ts";
import { entrySeam } from "./doubles/entry-seam.ts";
import { LIMITED, UNLIMITED } from "./doubles/entry-seam-limiters.ts";

const ROUTE = "/catalog/public/popular";
const CATALOG_TIMING = "db-connect;dur=48.0,db-query;dur=21.0,total;dur=75.0";
/** Distinct durations so a swapped or unmeasured segment turns the test red. */
const RATE_LIMIT_MS = 7;
const CATALOG_MS = 82;
const HEAD_CLEANUP_MS = 3;
const EDGE_TOTAL_MS = RATE_LIMIT_MS + CATALOG_MS;
const HEAD_EDGE_TOTAL_MS = EDGE_TOTAL_MS + HEAD_CLEANUP_MS;
const EDGE_TIMING = `edge-rate-limit;dur=7.0,edge-catalog;dur=82.0,edge-total;dur=${String(EDGE_TOTAL_MS)}.0`;
const HEAD_EDGE_TIMING = `edge-rate-limit;dur=7.0,edge-catalog;dur=82.0,edge-total;dur=${String(HEAD_EDGE_TOTAL_MS)}.0`;
/** Edge metric names and milliseconds only — never a description, host, credential or query. */
const EDGE_NAMES_AND_MILLISECONDS =
  /^(edge-rate-limit|edge-catalog|edge-total);dur=\d+(\.\d+)?(,(edge-rate-limit|edge-catalog|edge-total);dur=\d+(\.\d+)?)*$/;

/** Mock `performance.now` with a deterministic clock that steps only when a fake I/O call finishes. */
function fakeClock(t: TestContext): { advance(ms: number): void } {
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  return { advance: (ms: number) => { now += ms; } };
}

function timedLimiter(clock: { advance(ms: number): void }, allowed: boolean): RateLimit {
  return {
    limit: () => Promise.resolve().then(() => {
      clock.advance(RATE_LIMIT_MS);
      return { success: allowed };
    }),
  };
}

function timedCatalog(clock: { advance(ms: number): void }, answer: () => Response): Env["CATALOG"] {
  return {
    fetch: () => Promise.resolve().then(() => {
      clock.advance(CATALOG_MS);
      return answer();
    }),
  };
}

function stagingPopularSeam(
  t: TestContext,
  clock: { advance(ms: number): void },
  catalogAnswer: () => Response,
): ReturnType<typeof entrySeam> {
  return entrySeam(t, UNLIMITED, {
    APP_ENV: "staging",
    RATE_LIMITER: timedLimiter(clock, true),
    CATALOG: timedCatalog(clock, catalogAnswer),
  });
}

/** A catalog answer whose discarded HEAD body advances the clock when `headAnswer` cancels it. */
function cancelTimedCatalogResponse(clock: { advance(ms: number): void }): Response {
  const stream = new ReadableStream<Uint8Array>({
    start: (c) => { c.enqueue(new TextEncoder().encode('{"bangumi":[]}')); c.close(); },
    cancel: () => { clock.advance(HEAD_CLEANUP_MS); },
  });
  return new Response(stream, { headers: { "Content-Type": "application/json", "Server-Timing": CATALOG_TIMING } });
}

const PASS_THROUGH_CATALOG: Env["CATALOG"] = {
  fetch: () => Promise.resolve(Response.json({ bangumi: [] }, { headers: { "Server-Timing": CATALOG_TIMING } })),
};

void test("on staging, the public popularity read appends edge segments beside catalog's Server-Timing", async (t) => {
  const seam = stagingPopularSeam(t, fakeClock(t), () =>
    Response.json({ bangumi: [] }, { headers: { "Server-Timing": CATALOG_TIMING } }),
  );
  const response = await seam.send("GET", ROUTE);
  assert.equal(response.status, 200);
  assert.ok(response.headers.has("X-Request-Id"));
  assert.equal(response.headers.get("Server-Timing"), `${CATALOG_TIMING}, ${EDGE_TIMING}`);
});

void test("on staging, appending edge Server-Timing succeeds on an immutable service-binding response", async (t) => {
  const clock = fakeClock(t);
  const seam = entrySeam(t, UNLIMITED, {
    APP_ENV: "staging",
    RATE_LIMITER: timedLimiter(clock, true),
  });
  const response = await seam.send("GET", ROUTE);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Server-Timing"), "edge-rate-limit;dur=7.0,edge-catalog;dur=0.0,edge-total;dur=7.0");
});

void test("on staging, a rate-limited popularity read still answers its rate-limit and total timing", async (t) => {
  const clock = fakeClock(t);
  const seam = entrySeam(t, LIMITED, {
    APP_ENV: "staging",
    RATE_LIMITER: timedLimiter(clock, false),
  });
  const response = await seam.send("GET", ROUTE);
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("Server-Timing"), "edge-rate-limit;dur=7.0,edge-total;dur=7.0");
});

void test("on staging, a failing catalog binding leaves metric names and milliseconds only", async (t) => {
  t.mock.method(console, "warn", () => undefined);
  const seam = stagingPopularSeam(t, fakeClock(t), () => {
    throw new Error("upstream db.secret.internal refused bearer-token-fixture");
  });
  const response = await seam.send("GET", `${ROUTE}?limit=8`, { Authorization: "Bearer token-fixture-caller" });
  assert.equal(response.status, 500);
  const header = response.headers.get("Server-Timing");
  assert.equal(header, EDGE_TIMING);
  assert.match(header, EDGE_NAMES_AND_MILLISECONDS);
});

void test("on staging, HEAD /catalog/public/popular includes response cleanup in edge-total with no body", async (t) => {
  const clock = fakeClock(t);
  const seam = stagingPopularSeam(t, clock, () => cancelTimedCatalogResponse(clock));
  const response = await seam.send("HEAD", ROUTE);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "");
  assert.equal(response.headers.get("Server-Timing"), `${CATALOG_TIMING}, ${HEAD_EDGE_TIMING}`);
});

void test("on staging, a non-GET method on the popular path carries no Server-Timing", async (t) => {
  const seam = entrySeam(t, UNLIMITED, { APP_ENV: "staging" });
  const response = await seam.send("POST", ROUTE);
  assert.equal(response.status, 404);
  assert.equal(response.headers.has("Server-Timing"), false);
});

void test("on staging, an unexpected query parameter rejected before timing carries no Server-Timing", async (t) => {
  const seam = entrySeam(t, UNLIMITED, { APP_ENV: "staging" });
  const response = await seam.send("GET", `${ROUTE}?unexpected=1`);
  assert.equal(response.status, 400);
  assert.equal(response.headers.has("Server-Timing"), false);
});

void test("on staging, another public catalog route carries no edge Server-Timing", async (t) => {
  const seam = entrySeam(t, UNLIMITED, { APP_ENV: "staging" });
  const response = await seam.send("GET", "/catalog/public/anime-overview/3302");
  assert.equal(response.status, 200);
  assert.equal(response.headers.has("Server-Timing"), false);
});

for (const { label, vars } of [
  { label: "production", vars: { APP_ENV: "production" } },
  { label: "development", vars: { APP_ENV: "development" } },
  { label: "an unset APP_ENV", vars: {} },
  { label: "a differently cased APP_ENV", vars: { APP_ENV: "STAGING" } },
]) {
  void test(`on ${label}, the gateway writes no Server-Timing on the public popularity read`, async (t) => {
    const seam = entrySeam(t, UNLIMITED, vars);
    const response = await seam.send("GET", ROUTE);
    assert.equal(response.status, 200);
    assert.equal(response.headers.has("Server-Timing"), false);
  });
}

void test("outside staging, the public popularity read still hands on an upstream Server-Timing unchanged", async (t) => {
  const seam = entrySeam(t, UNLIMITED, { CATALOG: PASS_THROUGH_CATALOG });
  const response = await seam.send("GET", ROUTE);
  assert.equal(response.status, 200);
  assert.ok(response.headers.has("X-Request-Id"));
  assert.equal(response.headers.get("Server-Timing"), CATALOG_TIMING);
});
