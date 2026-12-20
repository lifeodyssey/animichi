import { param } from "@prisma/orm-postgres/relational-core/expression";
import type { Entry, EntryScan, UsageRow, UsageScan } from "@earendil-works/pi-agent-core/harness/session";
import type { SessionDatabase, SessionReader, SessionTransaction } from "./database.ts";

export async function readEntries(db: SessionReader, sessionId: string, ids: string[]): Promise<Map<string, Entry>> {
  if (ids.length === 0) return new Map();
  const rows = await db.orm.public.PiRecord.where({ sessionId, kind: "entry" }).where((row) => row.id.in(ids)).select("id", "payload").all();
  const found = new Map(rows.map(({ id, payload }) => [id, payload as unknown as Entry]));
  return new Map(ids.flatMap((id) => { const entry = found.get(id); return entry === undefined ? [] : [[id, entry] as const]; }));
}

function entryScanParams(query: EntryScan) {
  const { type = null, customType = null, fromSeq = null, toSeq = null } = query;
  return {
    type: param(type, { codecId: "pg/text@1" }),
    customType: param(customType, { codecId: "pg/text@1" }),
    fromSeq: param(fromSeq, { codecId: "pg/int8number@1" }),
    toSeq: param(toSeq, { codecId: "pg/int8number@1" }),
    limit: param(query.limit === undefined ? null : Math.max(0, query.limit), { codecId: "pg/int8number@1" }),
  };
}

function scanEntriesAscPlan(db: SessionDatabase, sessionId: string, params: ReturnType<typeof entryScanParams>) {
  return db.raw.sql`SELECT payload FROM pi_records WHERE session_id = ${sessionId} AND kind = 'entry'
    AND (${params.type}::text IS NULL OR payload->>'type' = ${params.type})
    AND (${params.customType}::text IS NULL OR payload->>'customType' = ${params.customType})
    AND (${params.fromSeq}::bigint IS NULL OR seq >= ${params.fromSeq})
    AND (${params.toSeq}::bigint IS NULL OR seq <= ${params.toSeq})
    ORDER BY seq ASC
    LIMIT ${params.limit}`.returnsRow({ payload: "pg/jsonb@1" }).build();
}

function scanEntriesDescPlan(db: SessionDatabase, sessionId: string, params: ReturnType<typeof entryScanParams>) {
  return db.raw.sql`SELECT payload FROM pi_records WHERE session_id = ${sessionId} AND kind = 'entry'
    AND (${params.type}::text IS NULL OR payload->>'type' = ${params.type})
    AND (${params.customType}::text IS NULL OR payload->>'customType' = ${params.customType})
    AND (${params.fromSeq}::bigint IS NULL OR seq >= ${params.fromSeq})
    AND (${params.toSeq}::bigint IS NULL OR seq <= ${params.toSeq})
    ORDER BY seq DESC
    LIMIT ${params.limit}`.returnsRow({ payload: "pg/jsonb@1" }).build();
}

export async function scanEntries(db: SessionDatabase, sessionId: string, query: EntryScan, runtime: Pick<SessionTransaction, "query"> = db.runtime()): Promise<Entry[]> {
  const params = entryScanParams(query);
  const plan = query.order === "desc" ? scanEntriesDescPlan(db, sessionId, params) : scanEntriesAscPlan(db, sessionId, params);
  return (await runtime.query(plan)).map(({ payload }) => payload as unknown as Entry);
}

export async function scanUsage(db: SessionReader, sessionId: string, query: UsageScan): Promise<UsageRow[]> {
  let rows = db.orm.public.PiRecord.where({ sessionId, kind: "usage" }).select("payload");
  if (query.fromSeq !== undefined) rows = rows.where((row) => row.seq.gte(query.fromSeq ?? 0));
  if (query.toSeq !== undefined) rows = rows.where((row) => row.seq.lte(query.toSeq ?? 0));
  rows = rows.orderBy((row) => query.order === "desc" ? row.seq.desc() : row.seq.asc());
  if (query.limit !== undefined) rows = rows.limit(Math.max(0, query.limit));
  return (await rows.all()).map(({ payload }) => payload as unknown as UsageRow);
}
