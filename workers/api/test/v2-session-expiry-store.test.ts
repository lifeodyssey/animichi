import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import type { ItineraryDraftPart } from "@animichi/contract";
import { MemoryV2SessionStore } from "../src/v2/session-store.ts";
import { handleV2SessionRequest } from "../src/v2/session-do.ts";
import { sqlStorageOf } from "./doubles/persistent-sqlite-guard.ts";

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
const TTL_MS = 24 * 60 * 60 * 1000;
const ACCESS = { tokenDigest: "digest-a", userId: undefined };

void test("MemoryV2SessionStore refuses record and swap after expiry without mutating state", () => {
  let now = 1_000;
  const store = new MemoryV2SessionStore(() => now);
  const ensured = store.ensure("s-mem", ACCESS);
  assert.equal(ensured.ok, true);
  assert.deepEqual(store.record("s-mem", [DRAFT], ACCESS), { ok: true });
  now += TTL_MS;
  const pulled = store.ensure("s-mem", ACCESS);
  assert.equal(pulled.ok, true);
  const snapshotBefore = pulled.snapshot;
  assert.deepEqual(store.record("s-mem", [], ACCESS), { ok: false, expired: true });
  assert.deepEqual(store.swap({ sessionId: "s-mem", groupId: "a", replacementPointId: "b" }, ACCESS), { ok: false, expired: true });
  const after = store.ensure("s-mem", ACCESS);
  assert.equal(after.ok, true);
  assert.deepEqual(after.snapshot.parts, [DRAFT]);
  assert.deepEqual(after.snapshot.parts, snapshotBefore.parts);
  assert.equal(after.snapshot.expired, true);
});

void test("EdgeGuard DO refuses expired record and swap actions without rewriting v2_sessions", async () => {
  const db = new DatabaseSync(":memory:");
  const sql = sqlStorageOf(db);
  const action = (body: Record<string, unknown>, nowMs: number): Promise<Response> => {
    return handleV2SessionRequest(new Request("https://edge-guard/v2-session", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "s-do", nowMs, ...body }),
    }), sql, nowMs);
  };
  const ensured = await action({ action: "ensure", access: { tokenDigest: "digest-a" } }, 1_000);
  assert.equal(ensured.status, 200);
  const recorded = await action({ action: "record", access: { tokenDigest: "digest-a" }, parts: [DRAFT] }, 1_100);
  assert.equal(recorded.status, 200);
  const rowSql = "SELECT session_id, owner_digest, claimed_user_id, metadata_json, parts_json, draft_json, request_json, expires_at FROM v2_sessions WHERE session_id = ?";
  const before: unknown = db.prepare(rowSql).get("s-do");
  const expiredAt = 1_000 + TTL_MS;
  const rec = await action({ action: "record", access: { tokenDigest: "digest-a" }, parts: [] }, expiredAt);
  assert.equal(rec.status, 410);
  assert.deepEqual(await rec.json(), { ok: false, expired: true });
  const swap = await action({ action: "swap", access: { tokenDigest: "digest-a" }, groupId: "a", replacementPointId: "b" }, expiredAt);
  assert.equal(swap.status, 410);
  assert.deepEqual(await swap.json(), { ok: false, expired: true });
  assert.deepEqual(db.prepare(rowSql).get("s-do"), before);
});
