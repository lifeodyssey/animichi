import test from "node:test";
import assert from "node:assert/strict";
import { SessionStreamPartV2Schema, type ItineraryDraftPart, type SessionStreamPartV2 } from "@animichi/contract";
import { createWorkerApp } from "../src/app.ts";
import { GUEST_TOKEN_HEADER } from "../src/v2/guest-token.ts";
import { v2SessionShardName } from "../src/v2/session-constants.ts";
import { DurableObjectV2SessionStore } from "../src/v2/session-store.ts";
import { persistentSqliteGuard, type PersistentSqliteGuard } from "./doubles/persistent-sqlite-guard.ts";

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
const SESSION_ID = "s-expired";
const CTX = { waitUntil: (promise: Promise<unknown>) => { void promise; }, passThroughOnException: () => undefined } as unknown as ExecutionContext;
const ABSENT = () => Promise.resolve({ ok: false, reason: "absent" } as const);

interface CountingCatalog {
  readonly fetch: (request: Request) => Promise<Response>;
  readonly calls: () => number;
}

function countingCatalog(): CountingCatalog {
  let count = 0;
  return {
    fetch: () => {
      count += 1;
      return Promise.resolve(Response.json(DRAFT));
    },
    calls: () => count,
  };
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

function sseParts(text: string): readonly SessionStreamPartV2[] {
  return text.split("\n\n").filter((frame) => frame.length > 0)
    .map((frame) => SessionStreamPartV2Schema.parse(JSON.parse(frame.replace(/^data: /, ""))));
}

function sessionRow(guard: PersistentSqliteGuard): unknown {
  const db = guard.shardDb(v2SessionShardName(SESSION_ID));
  assert.ok(db);
  return db.prepare("SELECT session_id, owner_digest, claimed_user_id, metadata_json, parts_json, draft_json, request_json, expires_at FROM v2_sessions WHERE session_id = ?")
    .get(SESSION_ID);
}

void test("expired durable sessions reject messages, chat stream and swap with zero catalog calls or row writes", async () => {
  const guard = persistentSqliteGuard();
  const catalog = countingCatalog();
  const env = { EDGE_GUARD: guard.namespace, CATALOG: catalog };
  const app = createWorkerApp({ authenticate: ABSENT });
  const created = await send(app, env, `/v1/v2/sessions/${SESSION_ID}/stream`, jsonInit({ request: { pointIds: ["a"] } }), "token-a");
  assert.equal(created.status, 200);
  assert.equal(catalog.calls(), 1);
  await new DurableObjectV2SessionStore(guard.namespace).expire(SESSION_ID);
  const before = sessionRow(guard);
  const callsBefore = catalog.calls();
  const message = await send(app, env, `/v1/v2/sessions/${SESSION_ID}/messages`,
    jsonInit({ text: "plan", request: { pointIds: ["a", "b"] } }), "token-a");
  assert.equal(message.status, 200);
  const messageParts = sseParts(await message.text());
  const lastMessage = messageParts.at(-1);
  assert.equal(lastMessage?.type === "session_error" && lastMessage.code, "session_expired");
  const stream = await send(app, env, `/v1/v2/sessions/${SESSION_ID}/stream`, jsonInit({ request: { pointIds: ["a"] } }), "token-a");
  assert.equal(stream.status, 200);
  const streamParts = sseParts(await stream.text());
  const lastStream = streamParts.at(-1);
  assert.equal(lastStream?.type === "session_error" && lastStream.code, "session_expired");
  const swap = await send(app, env, "/v1/v2/itinerary/swap",
    jsonInit({ sessionId: SESSION_ID, groupId: "a", replacementPointId: "b" }), "token-a");
  assert.equal(swap.status, 200);
  assert.deepEqual(await swap.json(), { outcome: "rejected", reason: "session_expired" });
  assert.equal(catalog.calls(), callsBefore);
  assert.deepEqual(sessionRow(guard), before);
});
