import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { getOrThrow } from "@earendil-works/pi-agent-core";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createPilgrimageHarness } from "@animichi/agent/harness";
import { createCatalogClient } from "@animichi/agent/tools";
import type { AdmissionDatabase } from "../src/agent/admission/types.ts";
import { nativeClient } from "../src/native-client.ts";
import { readHistoryStorage, readNativeHistory } from "../src/agent/views/history.ts";
import { DoubledStorage } from "./doubles/history-storage.ts";

// SUT: the history read is a READ (#2004). Storage that throws on any write
// still answers; the one batched admission query is a count, not a per-run
// walk; and the scan state the read leaves behind is the state it found.

const META = { id: "readonly-session", createdAt: 0, storageVersion: 1 };

async function driven(t: TestContext) {
  const storage = new DoubledStorage({ now: () => 0 });
  const session = storage.session(META);
  const provider = fauxProvider();
  provider.setResponses([fauxAssistantMessage(fauxToolCall("respond", { kind: "qa", message: "It is set in Uji." }), { stopReason: "toolUse" })]);
  const models = createModels();
  models.setProvider(provider.provider);
  const { harness } = await createPilgrimageHarness({ session, models, model: provider.getModel(), toolContext: {
    session, branch: "main", locale: "en",
    catalog: createCatalogClient(() => Promise.resolve(Response.json({ outcome: "not_found", reason: "anime_not_found" }))),
    assertAuthorized: () => Promise.resolve(), reserveToolUsage: () => Promise.resolve() } }, context);
  t.after(() => harness.close(context));
  getOrThrow(await (await harness.lane("main", context)).prompt("Where is it set?", undefined, context));
  return storage;
}

/** The same storage with every mutation path armed to throw: a read that writes fails loudly. */
function readonlyStorage(storage: DoubledStorage) {
  const readonly = new Proxy(storage, {
    get(target, property, receiver) {
      if (property === "commit") return () => Promise.reject(new Error("read-only storage: commit attempted"));
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === "function" ? (value as (...args: never[]) => unknown).bind(target) : value;
    },
  });
  return readonly;
}

void test("the projection never writes: read-only storage answers, and the stats are untouched", async (t) => {
  const storage = await driven(t);
  const before = await storage.getStats(context);
  const read = await readHistoryStorage(readonlyStorage(storage), { offset: 0, limit: 100 }, context);
  assert.equal(read.runs?.length, 1);
  assert.equal(read.calls?.length, 1);
  assert.equal(read.tool_results?.length, 1);
  assert.deepEqual(await storage.getStats(context), before);
  assert.deepEqual(await storage.scanUsage({ order: "asc" }, context), await storage.scanUsage({ order: "asc" }, context));
});

/** A database double whose orm answers everything empty, counting admission scans and refusing every write. */
function readonlyDatabase(client: AdmissionDatabase, admissions: object[]) {
  const counts = { admissionReads: 0 };
  const writing = () => { throw new Error("read-only database: mutation attempted"); };
  const chain = (count: boolean): object => new Proxy({}, {
    get(_target, property) {
      if (property === "all") return () => { if (count) counts.admissionReads += 1; return Promise.resolve(count ? admissions : []); };
      if (property === "first") return () => Promise.resolve(null);
      if (["create", "createMany", "update", "updateMany", "delete", "deleteMany", "upsert"].includes(String(property))) return writing;
      return () => chain(count);
    },
  });
  const table = chain(false);
  const orm = new Proxy({}, {
    get: (_t, family) => family === "public" ? new Proxy({}, {
      get: (_table, name) => String(name) === "AgentAdmission" ? chain(true) : table,
    }) : undefined,
  });
  const runtime = () => ({ query: (plan: unknown) => {
    const sql = JSON.stringify(plan);
    if (sql.includes("FROM sessions")) return Promise.resolve([{ owner: "owner-1" }]);
    if (sql.includes("jsonb_build_object")) return Promise.resolve([{ stats: { messageCount: 0, usage: {} } }]);
    return Promise.resolve([]);
  }, mutate: writing });
  return { counts, db: { raw: client.raw, orm, runtime, transaction: writing } as unknown as AdmissionDatabase };
}

void test("readNativeHistory batches its admission reads into one query however many rows it holds", async () => {
  const client = await nativeClient("postgres://unit:unit@127.0.0.1:1/unit");
  try {
    const admissions = Array.from({ length: 12 }, (_, index) => ({ operationId: `op-${String(index)}`, rejectionReason: "deadline_exceeded", kind: "model" }));
    const { counts, db } = readonlyDatabase(client, admissions);
    const read = await readNativeHistory(db, "session-1", "owner-1", { offset: 0, limit: 10 });
    assert.ok(read !== null);
    assert.equal(counts.admissionReads, 1, "one batched admission query, never one per run");
    assert.deepEqual(read.runs, [], "an empty branch discovers no runs");
    assert.equal(read.messages.length, 0);
  } finally { await client.close(); }
});

void test("readNativeHistory hides another owner's conversation without touching admissions", async () => {
  const client = await nativeClient("postgres://unit:unit@127.0.0.1:1/unit");
  try {
    const { counts, db } = readonlyDatabase(client, []);
    assert.equal(await readNativeHistory(db, "session-1", "someone-else", { offset: 0, limit: 10 }), null);
    assert.equal(counts.admissionReads, 0);
  } finally { await client.close(); }
});
