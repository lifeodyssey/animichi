import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { getOrThrow } from "@earendil-works/pi-agent-core";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { StorageBackedSession } from "@earendil-works/pi-agent-core/harness/session";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createPilgrimageHarness } from "@animichi/agent/harness";
import { createCatalogClient } from "@animichi/agent/tools";
import type { AdmissionDatabase } from "../src/agent/admission/types.ts";
import { nativeClient } from "../src/native-client.ts";
import { readHistoryStorage, readNativeHistory } from "../src/agent/views/history.ts";
import { DoubledStorage } from "./doubles/history-storage.ts";

// SUT: the history read is a READ (#2004). Storage that throws on any write
// still answers; admission reads are one session-scoped batch however many
// runs the session holds; and the scan state the read leaves behind is the
// state it found.

const META = { id: "readonly-session", createdAt: 0, storageVersion: 1 };

async function driven(t: TestContext) {
  const storage = new DoubledStorage({ now: () => 0 });
  const session = new StorageBackedSession(META, storage);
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

void test("the projection never writes: read-only storage answers, and the scan state is untouched", async (t) => {
  const storage = await driven(t);
  const statsBefore = await storage.getStats(context);
  const usageBefore = await storage.scanUsage({ order: "asc" }, context);
  const read = await readHistoryStorage(readonlyStorage(storage), { offset: 0, limit: 100 }, context);
  assert.equal(read.runs?.length, 1);
  assert.equal(read.calls?.length, 1);
  assert.equal(read.tool_results?.length, 1);
  assert.deepEqual(await storage.getStats(context), statsBefore, "stats before the read are stats after it");
  assert.deepEqual(await storage.scanUsage({ order: "asc" }, context), usageBefore, "the usage scan before the read is the usage scan after it");
});

interface ScalarSeed { namespace: string; key: string; value: unknown; seq: number }

/**
 * A database double over seeded scalar values, empty record tables and admission rows: every ORM admission
 * read is counted with its filter, every mutation throws, and raw scans answer from the seeds. The seeds
 * hold an empty branch (a null tip) whose terminal runs are discovered through the admission record alone.
 */
function readonlyDatabase(client: AdmissionDatabase, admissions: object[], scalars: ScalarSeed[], onResultScan?: () => void) {
  const admissionReads: { via: string; filter: unknown }[] = [];
  const writing = () => { throw new Error("read-only database: mutation attempted"); };
  const scalar = (filter: unknown) => {
    const match = typeof filter === "object" && filter !== null ? filter as Partial<ScalarSeed> : {};
    return scalars.find((seed) => seed.namespace === match.namespace && seed.key === match.key);
  };
  const chain = (table: string, where?: unknown): object => new Proxy({}, {
    get(_target, property) {
      const name = String(property);
      if (name === "where") return (filter: unknown) => chain(table, filter);
      if (name === "select" || name === "orderBy" || name === "limit") return () => chain(table, where);
      if (name === "all") return () => {
        if (table === "AgentAdmission") admissionReads.push({ via: "all", filter: where });
        return Promise.resolve(table === "AgentAdmission" ? [...admissions] : []);
      };
      if (name === "first") return (filter: unknown) => {
        if (table === "AgentAdmission") admissionReads.push({ via: "first", filter: filter ?? where });
        const found = table === "PiScalarValue" && filter !== undefined ? scalar(filter) : undefined;
        return Promise.resolve(found ? { value: found.value, seq: found.seq } : null);
      };
      if (["create", "createMany", "update", "updateMany", "delete", "deleteMany", "upsert"].includes(name)) return writing;
      return () => chain(table);
    },
  });
  const orm = new Proxy({}, {
    get: (_t, family) => family === "public" ? new Proxy({}, { get: (_table, name) => chain(String(name)) }) : undefined,
  });
  const runtime = () => ({ query: (plan: unknown) => {
    const sql = JSON.stringify(plan);
    if (sql.includes("FROM sessions")) return Promise.resolve([{ owner: "owner-1" }]);
    if (sql.includes('"value":"pi.result"')) {
      onResultScan?.();
      return Promise.resolve(scalars.filter((seed) => seed.namespace === "pi.result").map((seed) => ({ key: seed.key, seq: seed.seq, value: seed.value })));
    }
    if (sql.includes('"value":"pi.op.meta"')) return Promise.resolve([]);
    if (sql.includes("jsonb_build_object")) return Promise.resolve([{ stats: { messageCount: 0, usage: {} } }]);
    return Promise.resolve([]);
  }, mutate: writing });
  return { admissionReads, db: { raw: client.raw, orm, runtime, transaction: writing } as unknown as AdmissionDatabase };
}

const RUN = (operationId: string, status: string, startedAt: number) => ({
  namespace: "pi.result", key: operationId, seq: startedAt,
  value: { operationId, kind: "run", status, fromTipId: null, tipId: null, startedAt, endedAt: startedAt + 1 },
});

void test("readNativeHistory batches admission reads and enriches every terminal run from the one batch", async () => {
  const client = await nativeClient("postgres://unit:unit@127.0.0.1:1/unit");
  try {
    const admissions = [
      { operationId: "op-a", rejectionReason: null, kind: "model" },
      { operationId: "op-b", rejectionReason: "deadline_exceeded", kind: "model" },
      { operationId: "op-c", rejectionReason: "deadline_exceeded", kind: "tool" },
    ];
    const scalars: ScalarSeed[] = [
      { namespace: "pi.branch.tip", key: "main", value: null, seq: 1 },
      { namespace: "pi.lane.state", key: "main", value: { currentOperationId: null, lastOperationId: "op-b", inbox: [] }, seq: 2 },
      RUN("op-a", "completed", 1), RUN("op-b", "aborted", 2), RUN("op-c", "aborted", 3),
    ];
    const { admissionReads, db } = readonlyDatabase(client, admissions, scalars);
    const read = await readNativeHistory(db, "session-1", "owner-1", { offset: 0, limit: 10 });
    assert.ok(read !== null);
    assert.equal(admissionReads.length, 1, "one batched admission read, never one per run");
    assert.deepEqual(admissionReads[0], { via: "all", filter: { sessionId: "session-1" } }, "the batch is scoped to this session");
    assert.deepEqual(read.runs, [
      { run_id: "op-a", status: "succeeded" },
      { run_id: "op-b", status: "failed", reason: "deadline_exceeded" },
    ], "an empty branch still discovers its admitted terminal runs, the business reason enriching the native one");
    assert.deepEqual(read.run, { run_id: "op-b", status: "failed", reason: "deadline_exceeded" },
      "the singular latest run is enriched from the same one batch");
    assert.equal((read.runs ?? []).some((run) => run.run_id === "op-c"), false, "a non-model admission never marks a main run");
  } finally { await client.close(); }
});

void test("the admission batch can attribute a zero-entry run first seen during the result scan", async (t) => {
  const client = await nativeClient("postgres://unit:unit@127.0.0.1:1/unit");
  t.after(() => client.close());
  const admissions: object[] = [];
  const scalars: ScalarSeed[] = [];
  const { admissionReads, db } = readonlyDatabase(client, admissions, scalars, () => {
    admissions.push({ operationId: "just-ended", rejectionReason: "deadline_exceeded", kind: "model" });
    scalars.push(RUN("just-ended", "aborted", 1));
  });
  const read = await readNativeHistory(db, "session-1", "owner-1", { offset: 0, limit: 10 });
  assert.deepEqual(read?.runs, [{ run_id: "just-ended", status: "failed", reason: "deadline_exceeded" }]);
  assert.equal(admissionReads.length, 1);
});

void test("readNativeHistory hides another owner's conversation without touching admissions", async () => {
  const client = await nativeClient("postgres://unit:unit@127.0.0.1:1/unit");
  try {
    const { admissionReads, db } = readonlyDatabase(client, [], []);
    assert.equal(await readNativeHistory(db, "session-1", "someone-else", { offset: 0, limit: 10 }), null);
    assert.equal(admissionReads.length, 0);
  } finally { await client.close(); }
});
