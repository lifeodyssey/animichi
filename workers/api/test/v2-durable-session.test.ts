import test from "node:test";
import assert from "node:assert/strict";
import type { ItineraryDraftPart } from "@animichi/contract";
import { createWorkerApp } from "../src/app.ts";
import { GUEST_TOKEN_HEADER } from "../src/v2/guest-token.ts";
import { v2SessionShardName } from "../src/v2/session-constants.ts";
import { persistentSqliteGuard } from "./doubles/persistent-sqlite-guard.ts";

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
const ABSENT = () => Promise.resolve({ ok: false, reason: "absent" } as const);

function fakeCatalog(): { fetch: (request: Request) => Promise<Response> } {
  return { fetch: () => Promise.resolve(Response.json(DRAFT)) };
}

async function send(
  app: ReturnType<typeof createWorkerApp>,
  env: unknown,
  path: string,
  init: RequestInit,
  token?: string,
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (token !== undefined) headers.set(GUEST_TOKEN_HEADER, token);
  return await app.request(`https://api.test${path}`, { ...init, headers }, env as never, CTX);
}

function jsonInit(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

function sseParts(text: string): unknown[] {
  return text.split("\n\n").filter((frame) => frame.length > 0).map((frame) => JSON.parse(frame.replace(/^data: /, "")) as unknown);
}

function draftIn(parts: readonly unknown[]): ItineraryDraftPart {
  const found = parts.find((part): part is ItineraryDraftPart => {
    return typeof part === "object" && part !== null && "type" in part && part.type === "itinerary_draft";
  });
  assert.ok(found);
  return found;
}

function freshApp(): ReturnType<typeof createWorkerApp> {
  return createWorkerApp({ authenticate: ABSENT });
}

function assertStoredSessionRow(row: Record<string, unknown>): void {
  assert.ok(typeof row.owner_digest === "string" && row.owner_digest.length === 64);
  assert.notEqual(row.owner_digest, "token-a");
  assert.equal(row.claimed_user_id, null);
  assert.equal(typeof row.metadata_json, "string");
  assert.equal(typeof row.parts_json, "string");
  assert.equal(typeof row.draft_json, "string");
  assert.equal(typeof row.request_json, "string");
  assert.ok(typeof row.expires_at === "number" && row.expires_at > Date.now());
}

void test("default app composition persists v2 sessions in EdgeGuard SQLite across restarts and swaps update replay", async () => {
  const guard = persistentSqliteGuard();
  const env = { EDGE_GUARD: guard.namespace, CATALOG: fakeCatalog() };
  const created = await send(freshApp(), env, "/v1/v2/sessions/s-1/stream", jsonInit({ request: { pointIds: ["a"] } }), "token-a");
  assert.equal(created.status, 200);
  const createdParts = sseParts(await created.text());
  assert.equal((await send(freshApp(), env, "/v1/v2/sessions/s-1/stream", { method: "GET" })).status, 403);
  assert.equal((await send(freshApp(), env, "/v1/v2/sessions/s-1/stream", { method: "GET" }, "token-b")).status, 403);
  const replay = await send(freshApp(), env, "/v1/v2/sessions/s-1/stream", { method: "GET" }, "token-a");
  assert.equal(replay.status, 200);
  assert.deepEqual(sseParts(await replay.text()), createdParts);
  const swapped = await send(freshApp(), env, "/v1/v2/itinerary/swap",
    jsonInit({ sessionId: "s-1", groupId: "a", replacementPointId: "b" }), "token-a");
  assert.equal(swapped.status, 200);
  assert.equal((await swapped.json<{ outcome: string }>()).outcome, "swapped");
  const reconnected = await send(freshApp(), env, "/v1/v2/sessions/s-1/stream", { method: "GET" }, "token-a");
  const draft = draftIn(sseParts(await reconnected.text()));
  const stop = draft.stops[0];
  assert.ok(stop);
  assert.equal(stop.group.anchorPointId, "b");
  assert.deepEqual(stop.group.swapCandidates.map((point) => point.id), ["a"]);
  const db = guard.shardDb(v2SessionShardName("s-1"));
  assert.ok(db);
  const row = db.prepare("SELECT owner_digest, claimed_user_id, metadata_json, parts_json, draft_json, request_json, expires_at FROM v2_sessions WHERE session_id = ?")
    .get("s-1") as Record<string, unknown>;
  assertStoredSessionRow(row);
});

void test("durable session message turn returns SSE parts and replays them after a cold start", async () => {
  const guard = persistentSqliteGuard();
  const env = { EDGE_GUARD: guard.namespace, CATALOG: fakeCatalog() };
  const message = await send(freshApp(), env, "/v1/v2/sessions/s-2/messages",
    jsonInit({ text: "plan", request: { pointIds: ["a"] } }), "token-a");
  assert.equal(message.status, 200);
  assert.match(message.headers.get("content-type") ?? "", /text\/event-stream/);
  const parts = sseParts(await message.text());
  assert.equal(draftIn(parts).draftId, "d-1");
  const replay = await send(freshApp(), env, "/v1/v2/sessions/s-2/stream", { method: "GET" }, "token-a");
  assert.deepEqual(sseParts(await replay.text()), parts);
});
