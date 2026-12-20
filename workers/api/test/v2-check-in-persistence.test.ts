import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createWorkerApp } from "../src/app.ts";
import type { GatewayApp } from "../src/gateway/router.ts";
import { EdgeGuard } from "../src/protect/edge-guard.ts";
import type { GuardNamespace } from "../src/protect/guard-store.ts";
import { v2CheckInShardName } from "../src/v2/check-in-store.ts";
import { GUEST_TOKEN_HEADER } from "../src/v2/guest-token.ts";

const CTX = { waitUntil: (promise: Promise<unknown>) => { void promise; }, passThroughOnException: () => undefined } as unknown as ExecutionContext;

const ENTRY_ONE = { entryId: "e-1", pointId: "a", checkedInAt: "2026-12-20T00:00:00.000Z" };
const ENTRY_TWO = { entryId: "e-2", pointId: "b", checkedInAt: "2026-12-20T00:01:00.000Z" };

interface SqlOutcome {
  readonly rows: readonly Record<string, SqlStorageValue>[];
  readonly rowsWritten: number;
}

function sqliteBindings(values: readonly SqlStorageValue[]): readonly (string | number | null)[] {
  return values.map((value) => {
    if (typeof value === "string" || typeof value === "number" || value === null) return value;
    throw new TypeError("Unsupported SQLite binding");
  });
}

function runSql(db: DatabaseSync, query: string, bindings: readonly SqlStorageValue[]): SqlOutcome {
  const statement = db.prepare(query);
  const values = sqliteBindings(bindings);
  if (query.trimStart().toLowerCase().startsWith("select")) {
    const rows = statement.all(...values) as Record<string, SqlStorageValue>[];
    return { rows, rowsWritten: 0 };
  }
  const result = statement.run(...values);
  return { rows: [], rowsWritten: Number(result.changes) };
}

function cursorOf(outcome: SqlOutcome): SqlStorageCursor<Record<string, SqlStorageValue>> {
  let index = 0;
  const { rows } = outcome;
  return {
    next: () => {
      const row = rows[index];
      index += 1;
      return row === undefined ? { done: true, value: undefined } : { done: false, value: row };
    },
    toArray: () => [...rows],
    one: () => {
      const row = rows[0];
      if (row === undefined) throw new Error("Expected one row");
      return row;
    },
    raw: () => rows.map((row) => Object.values(row))[Symbol.iterator](),
    columnNames: rows[0] === undefined ? [] : Object.keys(rows[0]),
    get rowsRead() { return rows.length; },
    get rowsWritten() { return outcome.rowsWritten; },
    [Symbol.iterator]: function* () { yield* rows; },
  } as unknown as SqlStorageCursor<Record<string, SqlStorageValue>>;
}

function sqlStorageOf(db: DatabaseSync): SqlStorage {
  return {
    exec: (query: string, ...bindings: SqlStorageValue[]) => cursorOf(runSql(db, query, bindings)),
    get databaseSize() { return 0; },
    Cursor: undefined,
    Statement: undefined,
  } as unknown as SqlStorage;
}

interface PersistentGuard {
  readonly namespace: GuardNamespace;
  readonly rowCount: (deviceId: string) => number;
}

interface ShardBacking {
  readonly db: DatabaseSync;
  readonly sql: SqlStorage;
}

/** Real in-memory SQLite per shard, with a fresh EdgeGuard object per cold start. */
function persistentGuard(): PersistentGuard {
  const shards = new Map<string, ShardBacking>();
  const shardFor = (name: string): ShardBacking => {
    const existing = shards.get(name);
    if (existing !== undefined) return existing;
    const db = new DatabaseSync(":memory:");
    const created = { db, sql: sqlStorageOf(db) };
    shards.set(name, created);
    return created;
  };
  const kv = new Map<string, unknown>();
  let alarmAt: number | null = null;
  const namespace: GuardNamespace = {
    idFromName: (name: string) => name as unknown as DurableObjectId,
    get: (id: DurableObjectId) => {
      const backing = shardFor(String(id));
      const storage = {
        sql: backing.sql,
        get: (key: string) => Promise.resolve(kv.get(key)),
        put: (key: string, value: unknown) => { kv.set(key, value); return Promise.resolve(); },
        delete: (key: string) => Promise.resolve(kv.delete(key)),
        getAlarm: () => Promise.resolve(alarmAt),
        setAlarm: (at: number) => { alarmAt = at; return Promise.resolve(); },
      };
      const state = { storage } as unknown as DurableObjectState;
      const guard = new EdgeGuard(state, {});
      return { fetch: (request: Request) => guard.fetch(request) };
    },
  };
  return { namespace, rowCount: (deviceId) => countRows(shards.get(v2CheckInShardName(deviceId))?.db, deviceId) };
}

function countRows(db: DatabaseSync | undefined, deviceId: string): number {
  if (db === undefined) return 0;
  const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'v2_check_ins'").get();
  if (table === undefined) return 0;
  const row = db.prepare("SELECT COUNT(*) AS count FROM v2_check_ins WHERE device_id = ?").get(deviceId) as { count: number } | undefined;
  return row?.count ?? 0;
}

async function syncBatch(
  app: GatewayApp,
  env: never,
  body: unknown,
): Promise<{ status: number; body: { results: { entryId: string; status: string; reason?: string }[] } }> {
  const init = {
    method: "POST",
    headers: { "content-type": "application/json", [GUEST_TOKEN_HEADER]: "guest-token-persist" },
    body: JSON.stringify(body),
  };
  const response = await app.request("https://api.test/v1/v2/check-in-outbox/sync", init, env, CTX);
  return { status: response.status, body: await response.json() };
}

void test("default app persists v2 check-ins in the EdgeGuard DO across app instances and cold starts", async () => {
  const { namespace, rowCount } = persistentGuard();
  const env = { EDGE_GUARD: namespace } as never;
  const firstApp = createWorkerApp({});
  const accepted = await syncBatch(firstApp, env, { deviceId: "dev-1", entries: [ENTRY_ONE] });
  assert.equal(accepted.status, 200);
  assert.deepEqual(accepted.body, { results: [{ entryId: "e-1", status: "accepted" }] });
  assert.equal(rowCount("dev-1"), 1);

  const secondApp = createWorkerApp({});
  const replay = await syncBatch(secondApp, env, { deviceId: "dev-1", entries: [ENTRY_ONE, ENTRY_TWO] });
  assert.deepEqual(replay.body, {
    results: [
      { entryId: "e-1", status: "already_applied" },
      { entryId: "e-2", status: "accepted" },
    ],
  });
  assert.equal(rowCount("dev-1"), 2);
});

void test("EdgeGuard v2 check-in RPC rejects malformed batches without touching storage", async () => {
  const { namespace, rowCount } = persistentGuard();
  const shard = namespace.get(namespace.idFromName(v2CheckInShardName("dev-bad")));
  const response = await shard.fetch(new Request("https://edge-guard/v2-check-ins", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ deviceId: "dev-bad", entries: [] }),
  }));
  assert.equal(response.status, 400);
  assert.equal(rowCount("dev-bad"), 0);
});
