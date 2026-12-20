import test from "node:test";
import assert from "node:assert/strict";
import { SessionStreamPartV2Schema, type ItineraryDraftPart } from "@animichi/contract";
import { createWorkerApp, type WorkerDeps } from "../src/app.ts";
import { gatewayEnv } from "./doubles/entry-env.ts";
import { buildScreenshotRecognitionPart } from "../src/v2/screenshot.ts";
import { buildStreamParts } from "../src/v2/session-stream.ts";
import { MemoryV2SessionStore } from "../src/v2/session-store.ts";
import { MemoryV2CheckInStore } from "../src/v2/check-in-store.ts";
import { MemoryV2GuestClaimStore } from "../src/v2/guest-claim-store.ts";
import { GUEST_TOKEN_HEADER } from "../src/v2/guest-token.ts";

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

function fakeCatalog(answer: (body: unknown) => Response = () => Response.json(DRAFT)): { fetch: (request: Request) => Promise<Response> } {
  return { fetch: (request) => request.json().then((body) => Promise.resolve(answer(body)), () => Promise.resolve(answer(undefined))) };
}

function appWith(deps: WorkerDeps = {}) {
  return createWorkerApp({ v2Sessions: new MemoryV2SessionStore(), v2Claims: new MemoryV2GuestClaimStore(), ...deps });
}

async function send(app: ReturnType<typeof createWorkerApp>, path: string, init: RequestInit, env: unknown = gatewayEnv({ CATALOG: fakeCatalog() })): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set(GUEST_TOKEN_HEADER, "guest-token-surface");
  return await app.request(`https://api.test${path}`, { ...init, headers }, env as never, CTX);
}

function sseParts(text: string): unknown[] {
  return text.split("\n\n").filter((frame) => frame.length > 0).map((frame) => JSON.parse(frame.replace(/^data: /, "")) as unknown);
}

function jsonInit(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

void test("screenshot recognition clamps candidates and adds clarification only when unrecognized", () => {
  const none = buildScreenshotRecognitionPart(2, []);
  assert.deepEqual(none.metadata, { screenshotCount: 2, recognizedCount: 0 });
  assert.equal(none.candidates.length, 0);
  assert.ok(none.clarification);
  const many = buildScreenshotRecognitionPart(1, [{ point: POINT, confidence: 0.9 }, { point: POINT_B, confidence: 0.8 }]);
  assert.equal(many.metadata.recognizedCount, 1);
  assert.equal(many.candidates.length, 1);
  assert.equal(many.clarification, undefined);
  assert.throws(() => buildScreenshotRecognitionPart(0, []), /screenshotCount/);
  assert.throws(() => buildScreenshotRecognitionPart(51, []), /screenshotCount/);
});

void test("stream builder orders parts, validates micro-blocks, and emits planning failure", async () => {
  const failed = await buildStreamParts({ request: { pointIds: ["a"] } }, () => Promise.reject(new Error("down")));
  assert.deepEqual(failed.map((part) => part.type), ["fox_stage", "session_error"]);
  assert.equal(failed[1]?.type === "session_error" && failed[1].code, "planning_failed");
  const ok = await buildStreamParts({
    request: { pointIds: ["a"] },
    microBlocks: [{ kind: "TransitWalkStrip", transitMinutes: 1, walkMinutes: 3 }],
    error: { code: "internal", message: "boom", retryable: false },
  }, () => Promise.resolve(DRAFT));
  assert.deepEqual(ok.map((part) => part.type), ["fox_stage", "fox_stage", "itinerary_draft", "micro_block", "session_error"]);
  for (const part of ok) assert.equal(SessionStreamPartV2Schema.safeParse(part).success, true);
  assert.equal((await buildStreamParts({}, () => Promise.resolve(DRAFT)))[0]?.type, "fox_stage");
  const invalid = await buildStreamParts({ request: { pointIds: ["a"] } }, () => Promise.resolve({ ...DRAFT, totalPointCount: 51 }));
  assert.equal(invalid.at(-1)?.type, "session_error");
});

void test("plan route validates the request, forwards to catalog, and answers the validated draft", async () => {
  const app = appWith();
  const ok = await send(app, "/v1/v2/itinerary/plan", jsonInit({ pointIds: ["a"] }));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), DRAFT);
  const bad = await send(app, "/v1/v2/itinerary/plan", jsonInit({ pointIds: [] }));
  assert.equal(bad.status, 400);
  const broken = await send(app, "/v1/v2/itinerary/plan", jsonInit({ pointIds: ["a"] }), gatewayEnv({ CATALOG: fakeCatalog(() => Response.json({ bad: true })) }));
  assert.equal(broken.status, 502);
});

void test("stream POST emits fox stages, screenshot recognition, draft, micro-blocks and error as SSE", async () => {
  const app = appWith();
  const response = await send(app, "/v1/v2/sessions/s-1/stream", jsonInit({
    request: { pointIds: ["a"] },
    screenshots: { screenshotCount: 3 },
    microBlocks: [{ kind: "PointHoursNotice", pointId: "a", state: "open" }],
    error: { code: "rate_limited", message: "slow down", retryable: true },
  }));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
  const parts = sseParts(await response.text());
  assert.deepEqual(parts.map((part) => (part as { type: string }).type), ["fox_stage", "screenshot_recognition", "fox_stage", "fox_stage", "itinerary_draft", "micro_block", "session_error"]);
  for (const part of parts) assert.equal(SessionStreamPartV2Schema.safeParse(part).success, true);
  const reconnect = await send(app, "/v1/v2/sessions/s-1/stream", { method: "GET" });
  assert.deepEqual(sseParts(await reconnect.text()), parts);
});

void test("stream route rejects an invalid body and keeps fresh GET streams healthy until explicitly expired", async () => {
  const app = appWith();
  const invalid = await send(app, "/v1/v2/sessions/s-1/stream", jsonInit({ screenshots: { screenshotCount: 0 } }));
  assert.equal(invalid.status, 400);
  const fresh = await send(app, "/v1/v2/sessions/nope/stream", { method: "GET" });
  assert.equal(fresh.status, 200);
  const parts = sseParts(await fresh.text());
  assert.equal(parts.some((part) => (part as { type: string }).type === "session_error"), false);
  assert.equal(SessionStreamPartV2Schema.safeParse(parts[0]).success, true);
  const store = new MemoryV2SessionStore();
  const expiring = createWorkerApp({ v2Sessions: store });
  store.expire("nope");
  const expired = await send(expiring, "/v1/v2/sessions/nope/stream", { method: "GET" });
  const expiredParts = sseParts(await expired.text());
  assert.equal((expiredParts.at(-1) as { type: string; code?: string }).code, "session_expired");
});

void test("swap route uses the recorded session group and rejects missing groups or candidates", async () => {
  const app = appWith();
  await send(app, "/v1/v2/sessions/s-1/stream", jsonInit({ request: { pointIds: ["a"] } }));
  const swapped = await send(app, "/v1/v2/itinerary/swap", jsonInit({ sessionId: "s-1", groupId: "a", replacementPointId: "b" }));
  assert.equal(swapped.status, 200);
  assert.equal((await swapped.json<{ outcome: string }>()).outcome, "swapped");
  const badCandidate = await send(app, "/v1/v2/itinerary/swap", jsonInit({ sessionId: "s-1", groupId: "a", replacementPointId: "missing" }));
  assert.equal((await badCandidate.json<{ reason: string }>()).reason, "not_a_candidate");
  const expired = await send(app, "/v1/v2/itinerary/swap", jsonInit({ sessionId: "s-2", groupId: "a", replacementPointId: "b" }));
  assert.equal((await expired.json<{ reason: string }>()).reason, "session_expired");
});

void test("session message route validates the open turn's text and streams the parts", async () => {
  const app = appWith();
  const ok = await send(app, "/v1/v2/sessions/s-1/messages", jsonInit({ text: "hello" }));
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("content-type") ?? "", /text\/event-stream/);
  assert.equal(sseParts(await ok.text()).length > 0, true);
  const bad = await send(app, "/v1/v2/sessions/s-1/messages", jsonInit({ text: "" }));
  assert.equal(bad.status, 400);
});

void test("screenshot recognition route returns the recognition result and refuses bad metadata", async () => {
  const app = appWith();
  const ok = await send(app, "/v1/v2/screenshots/recognize", jsonInit({ screenshotCount: 2 }));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { candidates: [], clarification: buildScreenshotRecognitionPart(2, []).clarification });
  const bad = await send(app, "/v1/v2/screenshots/recognize", jsonInit({ screenshotCount: 99 }));
  assert.equal(bad.status, 400);
});

void test("outbox sync validates the bounded batch, auth status reads identity, and guest claim requires a verified human", async () => {
  const app = appWith({
    authenticate: () => Promise.resolve({ ok: true, userId: "u1", userType: "human" }),
    v2CheckIns: new MemoryV2CheckInStore(),
  });
  const sync = await send(app, "/v1/v2/check-in-outbox/sync", jsonInit({
    deviceId: "dev-1", entries: [{ entryId: "e-1", pointId: "a", checkedInAt: "2026-12-20T00:00:00.000Z" }],
  }));
  assert.equal(sync.status, 200);
  assert.deepEqual(await sync.json(), { results: [{ entryId: "e-1", status: "accepted" }] });
  const badSync = await send(app, "/v1/v2/check-in-outbox/sync", jsonInit({ deviceId: "dev-1", entries: [] }));
  assert.equal(badSync.status, 400);
  const status = await send(app, "/v1/v2/auth/status", { method: "GET" });
  assert.deepEqual(await status.json(), { status: "signed_in", accountId: "u1" });
  const claim = await send(app, "/v1/v2/guest/claim", jsonInit({ deviceId: "dev-1" }));
  assert.equal(claim.status, 200);
  const claimBody = await claim.json<{ claimedRouteId: string }>();
  assert.equal(typeof claimBody.claimedRouteId, "string");
  const unauth = appWith({ authenticate: () => Promise.resolve({ ok: false, reason: "absent" }) });
  const refused = await send(unauth, "/v1/v2/guest/claim", jsonInit({ deviceId: "dev-1" }));
  assert.equal(refused.status, 401);
  const signedOut = await send(unauth, "/v1/v2/auth/status", { method: "GET" });
  assert.deepEqual(await signedOut.json(), { status: "signed_out" });
});
