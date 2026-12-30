/**
 * SUT: `workers/api/src/v2/surface.ts` (`POST /v1/v2/sessions/:id/stream` and
 * `POST /v1/v2/sessions/:id/messages`).
 * Guards credential and session-ownership admission ahead of multi-MiB
 * screenshot body buffering, preserving body-validation contracts once admitted.
 */

import test from "node:test";
import assert from "node:assert/strict";
import type { ItineraryDraftPart } from "@animichi/contract";
import { createWorkerApp, type WorkerDeps } from "../src/app.ts";
import { MemoryV2CheckInStore } from "../src/v2/check-in-store.ts";
import { MemoryV2GuestClaimStore } from "../src/v2/guest-claim-store.ts";
import { GUEST_TOKEN_HEADER } from "../src/v2/guest-token.ts";
import { MemoryV2SessionStore } from "../src/v2/session-store.ts";
import { V2_MAX_SCREENSHOT_BODY_BYTES } from "../src/v2/session-stream.ts";
import { handleV2Request, type V2AuthResult, type V2SurfaceDeps } from "../src/v2/surface.ts";
import { gatewayEnv } from "./doubles/entry-env.ts";

const POINT = { id: "a", name: "Point A", bangumi_id: "b-1", screenshot_url: "a.jpg", latitude: 35, longitude: 135 };
const DRAFT: ItineraryDraftPart = {
  type: "itinerary_draft",
  draftId: "d-1",
  stops: [{
    group: { groupId: "a", anchorPointId: "a", points: [POINT], swapCandidates: [] },
    duration: { transitMinutes: 0, walkMinutes: 4, dwellMinutes: 8 },
  }],
  duration: { transitMinutes: 0, walkMinutes: 4, dwellMinutes: 8 },
  totalPointCount: 1,
};
const CTX = { waitUntil: (promise: Promise<unknown>) => { void promise; }, passThroughOnException: () => undefined } as unknown as ExecutionContext;
const ABSENT: V2AuthResult = { ok: false, reason: "absent" };
const INVALID: V2AuthResult = { ok: false, reason: "invalid" };
const UNVERIFIABLE: V2AuthResult = { ok: false, reason: "unverifiable", detail: "jwks 503" };
const STREAM_PATH = "/v1/v2/sessions/s-1/stream";
const MESSAGE_PATH = "/v1/v2/sessions/s-1/messages";

interface TrackedBody {
  readonly init: RequestInit;
  pulls(): number;
}

function makeStreamingOversizedBody(headers: Readonly<Record<string, string>> = {}): TrackedBody {
  let pullCount = 0;
  const body = new ReadableStream<Uint8Array>({
    pull: (controller) => {
      pullCount += 1;
      controller.enqueue(new Uint8Array(V2_MAX_SCREENSHOT_BODY_BYTES + 1));
      controller.close();
    },
  }, { highWaterMark: 0 });
  const init = {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
    duplex: "half",
  } as RequestInit;
  return { init, pulls: () => pullCount };
}

function makeDeclaredOversizedBody(headers: Readonly<Record<string, string>> = {}): TrackedBody {
  return makeStreamingOversizedBody({
    "content-length": String(V2_MAX_SCREENSHOT_BODY_BYTES + 1024),
    ...headers,
  });
}

function makeSurfaceDeps(auth: V2AuthResult, sessions = new MemoryV2SessionStore()): V2SurfaceDeps {
  return {
    env: { CATALOG: { fetch: () => Promise.resolve(Response.json(DRAFT)) } },
    sessions,
    checkIns: new MemoryV2CheckInStore(),
    claims: new MemoryV2GuestClaimStore(),
    screenshots: { recognize: () => [] },
    authenticate: () => Promise.resolve(auth),
  };
}

function makeGatewayApp(deps: WorkerDeps = {}): ReturnType<typeof createWorkerApp> {
  return createWorkerApp({
    authenticate: () => Promise.resolve(ABSENT),
    v2Sessions: new MemoryV2SessionStore(),
    v2CheckIns: new MemoryV2CheckInStore(),
    v2Claims: new MemoryV2GuestClaimStore(),
    ...deps,
  });
}

async function sendGateway(app: ReturnType<typeof createWorkerApp>, path: string, init: RequestInit): Promise<Response> {
  const env = gatewayEnv({ CATALOG: { fetch: () => Promise.resolve(Response.json(DRAFT)) } });
  return app.request(`https://api.test${path}`, init, env, CTX);
}

void test("anonymous stream and message turns without a guest token reject 401 without reading the body", async () => {
  const app = makeGatewayApp();
  const streamChunked = makeStreamingOversizedBody();
  const streamDeclared = makeDeclaredOversizedBody();
  const messageChunked = makeStreamingOversizedBody();
  const messageDeclared = makeDeclaredOversizedBody();

  assert.equal((await sendGateway(app, STREAM_PATH, streamChunked.init)).status, 401);
  assert.equal((await sendGateway(app, STREAM_PATH, streamDeclared.init)).status, 401);
  assert.equal((await sendGateway(app, MESSAGE_PATH, messageChunked.init)).status, 401);
  assert.equal((await sendGateway(app, MESSAGE_PATH, messageDeclared.init)).status, 401);
  assert.equal(streamChunked.pulls() + streamDeclared.pulls() + messageChunked.pulls() + messageDeclared.pulls(), 0);
});

void test("pure v2 surface rejects invalid (401) and unverifiable (503) credentials before reading stream or message bodies", async () => {
  const withToken = { [GUEST_TOKEN_HEADER]: "token-a" };
  const invalidDeps = makeSurfaceDeps(INVALID);
  const invalidStream = makeStreamingOversizedBody(withToken);
  const invalidMessage = makeDeclaredOversizedBody(withToken);
  assert.equal((await handleV2Request(new Request(`https://api.test${STREAM_PATH}`, invalidStream.init), invalidDeps)).status, 401);
  assert.equal((await handleV2Request(new Request(`https://api.test${MESSAGE_PATH}`, invalidMessage.init), invalidDeps)).status, 401);
  assert.equal(invalidStream.pulls() + invalidMessage.pulls(), 0);

  const unverifiableDeps = makeSurfaceDeps(UNVERIFIABLE);
  const unverifiableStream = makeStreamingOversizedBody(withToken);
  const unverifiableMessage = makeDeclaredOversizedBody(withToken);
  assert.equal((await handleV2Request(new Request(`https://api.test${STREAM_PATH}`, unverifiableStream.init), unverifiableDeps)).status, 503);
  assert.equal((await handleV2Request(new Request(`https://api.test${MESSAGE_PATH}`, unverifiableMessage.init), unverifiableDeps)).status, 503);
  assert.equal(unverifiableStream.pulls() + unverifiableMessage.pulls(), 0);
});

void test("non-owner guest tokens reject 403 on stream and message turns without reading the body", async () => {
  const sessions = new MemoryV2SessionStore();
  const app = makeGatewayApp({ v2Sessions: sessions });
  const seeded = await sendGateway(app, STREAM_PATH, {
    method: "POST",
    headers: { "content-type": "application/json", [GUEST_TOKEN_HEADER]: "token-owner" },
    body: JSON.stringify({ request: { pointIds: ["a"] } }),
  });
  assert.equal(seeded.status, 200);

  const intruderToken = { [GUEST_TOKEN_HEADER]: "token-intruder" };
  const streamChunked = makeStreamingOversizedBody(intruderToken);
  const streamDeclared = makeDeclaredOversizedBody(intruderToken);
  const messageChunked = makeStreamingOversizedBody(intruderToken);
  const messageDeclared = makeDeclaredOversizedBody(intruderToken);

  assert.equal((await sendGateway(app, STREAM_PATH, streamChunked.init)).status, 403);
  assert.equal((await sendGateway(app, STREAM_PATH, streamDeclared.init)).status, 403);
  assert.equal((await sendGateway(app, MESSAGE_PATH, messageChunked.init)).status, 403);
  assert.equal((await sendGateway(app, MESSAGE_PATH, messageDeclared.init)).status, 403);
  assert.equal(streamChunked.pulls() + streamDeclared.pulls() + messageChunked.pulls() + messageDeclared.pulls(), 0);
});

void test("admitted session owners keep 413 oversized, 400 malformed, and 200 SSE contracts", async () => {
  const app = makeGatewayApp();
  const ownerHeaders = { "content-type": "application/json", [GUEST_TOKEN_HEADER]: "token-owner" };
  const oversizedStream = makeStreamingOversizedBody({ [GUEST_TOKEN_HEADER]: "token-owner" });
  const oversizedMessage = makeDeclaredOversizedBody({ [GUEST_TOKEN_HEADER]: "token-owner" });

  assert.equal((await sendGateway(app, STREAM_PATH, oversizedStream.init)).status, 413);
  assert.equal(oversizedStream.pulls(), 1);
  assert.equal((await sendGateway(app, MESSAGE_PATH, oversizedMessage.init)).status, 413);
  assert.equal(oversizedMessage.pulls(), 0);
  assert.equal((await sendGateway(app, MESSAGE_PATH, { method: "POST", headers: ownerHeaders, body: JSON.stringify({ text: "" }) })).status, 400);
  assert.equal((await sendGateway(app, MESSAGE_PATH, { method: "POST", headers: ownerHeaders, body: JSON.stringify({ text: "plan" }) })).status, 200);
});
