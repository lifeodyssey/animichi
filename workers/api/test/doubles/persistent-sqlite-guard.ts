import { DatabaseSync } from "node:sqlite";
import { EdgeGuard } from "../../src/protect/edge-guard.ts";
import type { GuardNamespace } from "../../src/protect/guard-store.ts";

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

export function sqlStorageOf(db: DatabaseSync): SqlStorage {
  return {
    exec: (query: string, ...bindings: SqlStorageValue[]) => cursorOf(runSql(db, query, bindings)),
    get databaseSize() { return 0; },
    Cursor: undefined,
    Statement: undefined,
  } as unknown as SqlStorage;
}

interface ShardBacking {
  readonly db: DatabaseSync;
  readonly kv: Map<string, unknown>;
  readonly alarm: { at: number | null };
}

export interface PersistentSqliteGuard {
  readonly namespace: GuardNamespace;
  readonly shardDb: (name: string) => DatabaseSync | undefined;
}

/** Real in-memory SQLite + transactional KV per shard, with a fresh EdgeGuard per cold start. */
export function persistentSqliteGuard(env: Record<string, unknown> = {}): PersistentSqliteGuard {
  const shards = new Map<string, ShardBacking>();
  const shardFor = (name: string): ShardBacking => {
    const existing = shards.get(name);
    if (existing !== undefined) return existing;
    const created: ShardBacking = { db: new DatabaseSync(":memory:"), kv: new Map(), alarm: { at: null } };
    shards.set(name, created);
    return created;
  };
  const namespace: GuardNamespace = {
    idFromName: (name: string) => name as unknown as DurableObjectId,
    get: (id: DurableObjectId) => {
      const backing = shardFor(String(id));
      const storage = {
        sql: sqlStorageOf(backing.db),
        get: (key: string) => Promise.resolve(backing.kv.get(key)),
        put: (key: string, value: unknown) => { backing.kv.set(key, value); return Promise.resolve(); },
        delete: (key: string) => Promise.resolve(backing.kv.delete(key)),
        getAlarm: () => Promise.resolve(backing.alarm.at),
        setAlarm: (at: number) => { backing.alarm.at = at; return Promise.resolve(); },
      };
      const guard = new EdgeGuard({ storage } as unknown as DurableObjectState, env);
      return { fetch: (request: Request) => guard.fetch(request) };
    },
  };
  return { namespace, shardDb: (name) => shards.get(name)?.db };
}
