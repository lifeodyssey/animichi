/**
 * SUT: the gateway's signed-in itinerary door, `POST /v1/itinerary`, entered as
 * the Worker is entered. The route-detail page plans a saved route's itinerary
 * through it; the catalog procedure behind it has no public door of its own, so
 * what the edge lets through is the whole of its abuse protection: a verified
 * account, the durable limiter, and a bounded request.
 *
 * test-type: characterization
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { Env } from "../src/env.ts";
import { entrySeam, HUMAN, INVALID, UNVERIFIABLE } from "./doubles/entry-seam.ts";
import { NOT_FOUND } from "./doubles/entry-envelopes.ts";
import { LIMITED, UNLIMITED } from "./doubles/entry-seam-limiters.ts";

const PATH = "/v1/itinerary";
const JSON_BODY = { "Content-Type": "application/json", ...HUMAN };
const CHARGED = ["auth u1", "coarse authed:u1", "rate:authed:u1 POST /rate-limit"];
const MAX_POINT_IDS = 500;
const MAX_POINT_ID_CHARS = 128;

interface Forwarded { readonly method: string; readonly path: string; readonly headers: Headers; readonly body: string }

/** A CATALOG binding that keeps what the gateway forwarded, whole. */
function catalogKeeping(seen: Forwarded[]): Env["CATALOG"] {
  return {
    fetch: async (request) => {
      const { pathname, search } = new URL(request.url);
      seen.push({ method: request.method, path: `${pathname}${search}`, headers: request.headers, body: await request.text() });
      return Response.json({ ordered_points: [], point_count: 0 });
    },
  };
}

/** The one request the catalog was asked, or a failure of the case. */
function onlyForward(seen: readonly Forwarded[]): Forwarded {
  assert.equal(seen.length, 1);
  const [only] = seen;
  assert.ok(only);
  return only;
}

function pointIds(count: number, chars = 4): string[] {
  return Array.from({ length: count }, (_, index) => String(index).padStart(chars, "0"));
}

void test("a verified account's plan is forwarded to the catalog procedure and its answer returned", async (t) => {
  const seen: Forwarded[] = [];
  const seam = entrySeam(t, UNLIMITED, { CATALOG: catalogKeeping(seen) });
  const response = await seam.send("POST", PATH, JSON_BODY, JSON.stringify({ point_ids: ["p1", "p2"], pacing: "chill" }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ordered_points: [], point_count: 0 });
  assert.deepEqual(seam.log, CHARGED);
  assert.equal(seen.length, 1);
  assert.deepEqual([onlyForward(seen).method, onlyForward(seen).path], ["POST", "/catalog/itinerary"]);
  assert.deepEqual(JSON.parse(onlyForward(seen).body), { point_ids: ["p1", "p2"], pacing: "chill" });
});

void test("the forward carries the request ID and no credential or identity", async (t) => {
  const seen: Forwarded[] = [];
  const seam = entrySeam(t, UNLIMITED, { CATALOG: catalogKeeping(seen) });
  await seam.send("POST", PATH, { ...JSON_BODY, Cookie: "aid=x", "X-User-Id": "forged" }, JSON.stringify({ point_ids: ["p1"] }));
  const { headers } = onlyForward(seen);
  assert.equal(headers.get("Authorization"), null);
  assert.equal(headers.get("Cookie"), null);
  assert.equal(headers.get("X-User-Id"), null);
  assert.match(headers.get("X-Request-Id") ?? "", /^[0-9a-f-]{36}$/);
});

void test("fields the contract does not name are dropped and the query string is not forwarded", async (t) => {
  const seen: Forwarded[] = [];
  const seam = entrySeam(t, UNLIMITED, { CATALOG: catalogKeeping(seen) });
  await seam.send("POST", `${PATH}?debug=1`, JSON_BODY, JSON.stringify({ point_ids: ["p1"], user_id: "someone-else" }));
  assert.equal(onlyForward(seen).path, "/catalog/itinerary");
  assert.deepEqual(JSON.parse(onlyForward(seen).body), { point_ids: ["p1"] });
});

void test("a caller with no credential is refused 401 before the limiter or the catalog", async (t) => {
  const seam = entrySeam(t);
  const response = await seam.send("POST", PATH, { "Content-Type": "application/json" }, JSON.stringify({ point_ids: ["p1"] }));
  assert.equal(response.status, 401);
  assert.deepEqual(seam.log, ["auth absent"]);
});

void test("a rejected credential is refused 401 and one that cannot be checked 503", async (t) => {
  const seam = entrySeam(t);
  const body = JSON.stringify({ point_ids: ["p1"] });
  assert.equal((await seam.send("POST", PATH, INVALID, body)).status, 401);
  assert.equal((await seam.send("POST", PATH, UNVERIFIABLE, body)).status, 503);
  assert.deepEqual(seam.log, ["auth invalid", "auth unverifiable"]);
});

void test("a caller over the burst limit is answered 429 and the catalog is not asked", async (t) => {
  const seam = entrySeam(t, LIMITED);
  const response = await seam.send("POST", PATH, JSON_BODY, JSON.stringify({ point_ids: ["p1"] }));
  assert.equal(response.status, 429);
  assert.deepEqual(seam.log, ["auth u1", "coarse authed:u1"]);
});

void test("a limiter outage fails closed with 503 and the catalog is not asked", async (t) => {
  const seam = entrySeam(t, { coarse: Number.POSITIVE_INFINITY, durable: "down" });
  const response = await seam.send("POST", PATH, JSON_BODY, JSON.stringify({ point_ids: ["p1"] }));
  assert.equal(response.status, 503);
  assert.equal(seam.log.some((line) => line.startsWith("catalog ")), false);
});

void test("a plan of exactly the most points the saved-route cap allows is forwarded", async (t) => {
  const seen: Forwarded[] = [];
  const seam = entrySeam(t, UNLIMITED, { CATALOG: catalogKeeping(seen) });
  const ids = Array.from({ length: MAX_POINT_IDS }, () => "あ".repeat(MAX_POINT_ID_CHARS));
  const response = await seam.send("POST", PATH, JSON_BODY, JSON.stringify({ point_ids: ids }));
  assert.equal(response.status, 200);
  assert.equal(seen.length, 1);
});

void test("more point ids than the cap is refused 400 before the catalog", async (t) => {
  const seen: Forwarded[] = [];
  const seam = entrySeam(t, UNLIMITED, { CATALOG: catalogKeeping(seen) });
  const response = await seam.send("POST", PATH, JSON_BODY, JSON.stringify({ point_ids: pointIds(MAX_POINT_IDS + 1) }));
  assert.equal(response.status, 400);
  assert.equal(seen.length, 0);
});

void test("a point id longer than the cap is refused 400 before the catalog", async (t) => {
  const seen: Forwarded[] = [];
  const seam = entrySeam(t, UNLIMITED, { CATALOG: catalogKeeping(seen) });
  const response = await seam.send("POST", PATH, JSON_BODY, JSON.stringify({ point_ids: ["x".repeat(MAX_POINT_ID_CHARS + 1)] }));
  assert.equal(response.status, 400);
  assert.equal(seen.length, 0);
});

const NOT_A_PLAN: readonly (readonly [string, string])[] = [
  ["text that is not JSON", "not json"], ["an empty object", "{}"], ["an empty body", ""], ["an array", "[]"],
  ["point_ids that is not a list", '{"point_ids":"p1"}'], ["a pacing the contract does not name", '{"point_ids":["p1"],"pacing":"sprint"}'],
];

NOT_A_PLAN.forEach(([what, body]) => {
  void test(`${what} is refused 400 before the catalog`, async (t) => {
    const seen: Forwarded[] = [];
    const seam = entrySeam(t, UNLIMITED, { CATALOG: catalogKeeping(seen) });
    assert.equal((await seam.send("POST", PATH, JSON_BODY, body)).status, 400);
    assert.equal(seen.length, 0);
  });
});

const BODY_CAP_BYTES = 256 * 1024;

/** A request body that counts how often the gateway pulled from it, and is not pulled until read. */
function countedBody(text: string): { readonly stream: ReadableStream<Uint8Array>; readonly pulls: () => number } {
  let pulls = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull: (controller) => { pulls += 1; controller.enqueue(new TextEncoder().encode(text)); controller.close(); },
  }, { highWaterMark: 0 });
  return { stream, pulls: () => pulls };
}

void test("a body that declares more than the byte cap is refused 413 without reading it", async (t) => {
  const seen: Forwarded[] = [];
  const seam = entrySeam(t, UNLIMITED, { CATALOG: catalogKeeping(seen) });
  const body = countedBody(JSON.stringify({ point_ids: ["p1"] }));
  const declared = { ...JSON_BODY, "Content-Length": String(BODY_CAP_BYTES + 1) };
  assert.equal((await seam.send("POST", PATH, declared, body.stream)).status, 413);
  assert.equal(body.pulls(), 0);
  assert.equal(seen.length, 0);
});

void test("a body streamed past the byte cap with no declared length is refused 413 before the catalog", async (t) => {
  const seen: Forwarded[] = [];
  const seam = entrySeam(t, UNLIMITED, { CATALOG: catalogKeeping(seen) });
  const body = countedBody(JSON.stringify({ point_ids: ["p1"], origin: "x".repeat(BODY_CAP_BYTES) }));
  assert.equal((await seam.send("POST", PATH, JSON_BODY, body.stream)).status, 413);
  assert.equal(body.pulls(), 1);
  assert.equal(seen.length, 0);
});

["GET", "PUT", "DELETE"].forEach((method) => {
  void test(`${method} on the path is the shared 404 with nothing asked`, async (t) => {
    const seam = entrySeam(t);
    const response = await seam.send(method, PATH, HUMAN);
    assert.equal(response.status, 404);
    assert.equal(await response.text(), NOT_FOUND);
    assert.deepEqual(seam.log, []);
  });
});
