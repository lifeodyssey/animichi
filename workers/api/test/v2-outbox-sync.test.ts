import test from "node:test";
import assert from "node:assert/strict";
import { createWorkerApp } from "../src/app.ts";
import { gatewayEnv } from "./doubles/entry-env.ts";
import { MemoryV2CheckInStore } from "../src/v2/check-in-store.ts";
import { GUEST_TOKEN_HEADER } from "../src/v2/guest-token.ts";

const CTX = { waitUntil: (promise: Promise<unknown>) => { void promise; }, passThroughOnException: () => undefined } as unknown as ExecutionContext;

function jsonInit(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

async function syncBatch(
  app: ReturnType<typeof createWorkerApp>,
  body: unknown,
): Promise<{ status: number; body: { results: { entryId: string; status: string; reason?: string }[] } }> {
  const init = jsonInit(body);
  const headers = new Headers(init.headers);
  headers.set(GUEST_TOKEN_HEADER, "guest-token-outbox");
  const response = await app.request("https://api.test/v1/v2/check-in-outbox/sync", { ...init, headers }, gatewayEnv(), CTX);
  return { status: response.status, body: await response.json() };
}

const ENTRY_ONE = { entryId: "e-1", pointId: "a", checkedInAt: "2026-12-20T00:00:00.000Z" };
const ENTRY_TWO = { entryId: "e-2", pointId: "b", checkedInAt: "2026-12-20T00:01:00.000Z" };

void test("outbox sync persists per entry idempotently and reports already_applied on duplicate replay", async () => {
  const store = new MemoryV2CheckInStore();
  const app = createWorkerApp({ v2CheckIns: store });
  const first = await syncBatch(app, { deviceId: "dev-1", entries: [ENTRY_ONE] });
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, { results: [{ entryId: "e-1", status: "accepted" }] });
  const duplicate = await syncBatch(app, { deviceId: "dev-1", entries: [ENTRY_ONE] });
  assert.deepEqual(duplicate.body, { results: [{ entryId: "e-1", status: "already_applied" }] });
  assert.equal(store.size(), 1);
  assert.equal(store.has("dev-1", "e-1"), true);
});

void test("outbox sync reports a partial batch failure without persisting the failed entry", async () => {
  const store = new MemoryV2CheckInStore({
    fail: (_deviceId, entry) => entry.entryId === "e-2" ? "temporarily_unavailable" : undefined,
  });
  const app = createWorkerApp({ v2CheckIns: store });
  const answer = await syncBatch(app, { deviceId: "dev-1", entries: [ENTRY_ONE, ENTRY_TWO] });
  assert.deepEqual(answer.body, {
    results: [
      { entryId: "e-1", status: "accepted" },
      { entryId: "e-2", status: "failed", reason: "temporarily_unavailable" },
    ],
  });
  assert.equal(store.has("dev-1", "e-1"), true);
  assert.equal(store.has("dev-1", "e-2"), false);
});

void test("outbox sync accepts a clean storage seam injection and scopes entries by device", async () => {
  const store = new MemoryV2CheckInStore();
  const app = createWorkerApp({ v2CheckIns: store });
  await syncBatch(app, { deviceId: "dev-1", entries: [ENTRY_ONE] });
  const otherDevice = await syncBatch(app, { deviceId: "dev-2", entries: [ENTRY_ONE] });
  assert.deepEqual(otherDevice.body, { results: [{ entryId: "e-1", status: "accepted" }] });
  assert.equal(store.size(), 2);
});

void test("outbox sync keys entries by nested deviceId/entryId pairs without delimiter collisions", async () => {
  const store = new MemoryV2CheckInStore();
  const app = createWorkerApp({ v2CheckIns: store });
  const first = await syncBatch(app, { deviceId: "a:b", entries: [{ ...ENTRY_ONE, entryId: "c" }] });
  const second = await syncBatch(app, { deviceId: "a", entries: [{ ...ENTRY_ONE, entryId: "b:c" }] });
  assert.deepEqual(first.body, { results: [{ entryId: "c", status: "accepted" }] });
  assert.deepEqual(second.body, { results: [{ entryId: "b:c", status: "accepted" }] });
  assert.equal(store.size(), 2);
  assert.equal(store.has("a:b", "c"), true);
  assert.equal(store.has("a", "b:c"), true);
});
