/// <reference types="@cloudflare/workers-types" />

/**
 * EdgeGuard SQLite handlers for v2 check-in replay and per-device ownership.
 * The owner row is created on the first sync and every later sync requires
 * the matching capability digest or the claimed authenticated user.
 */

import { z } from "zod";
import {
  CheckInOutboxBatchRequestSchema,
  type CheckInOutboxBatchRequest,
  type CheckInOutboxEntry,
} from "@animichi/contract";
import { authorizeFirst, authorizeOwner, constantTimeEqual, type V2GuestAccess } from "./guest-token.ts";

const CHECK_IN_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS v2_check_ins (
  device_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  PRIMARY KEY (device_id, entry_id)
)`;

const OWNER_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS v2_check_in_owners (
  device_id TEXT PRIMARY KEY,
  owner_digest TEXT,
  claimed_user_id TEXT,
  created_at TEXT NOT NULL
)`;

const AccessSchema = z.object({
  tokenDigest: z.string().min(1).optional(),
  userId: z.string().min(1).optional(),
}).strict();

const SyncBodySchema = z.object({
  deviceId: z.string().min(1),
  entries: CheckInOutboxBatchRequestSchema.shape.entries,
  access: AccessSchema.optional(),
}).strict();

const OwnerBodySchema = z.object({
  action: z.enum(["verify", "claim"]),
  deviceId: z.string().min(1),
  tokenDigest: z.string().min(1).optional(),
  userId: z.string().min(1).optional(),
}).strict();

interface OwnerRow {
  readonly owner_digest: string | null;
  readonly claimed_user_id: string | null;
}

export interface StoredV2CheckInResult {
  readonly entryId: string;
  readonly status: "accepted" | "already_applied";
}

export async function handleV2CheckInsRequest(
  request: Request,
  sql: SqlStorage | undefined,
  nowMs: number,
): Promise<Response> {
  if (request.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405);
  if (sql === undefined) return jsonResponse({ error: "storage_unavailable" }, 503);
  const parsed = SyncBodySchema.safeParse(await readJson(request));
  if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400);
  sql.exec(CHECK_IN_TABLE_SQL);
  sql.exec(OWNER_TABLE_SQL);
  const decision = authorizeDevice(sql, parsed.data.deviceId, accessOf(parsed.data.access), nowMs);
  if (decision !== "allowed") return accessDenied(decision);
  const batch: CheckInOutboxBatchRequest = { deviceId: parsed.data.deviceId, entries: parsed.data.entries };
  const results = storeV2CheckIns(sql, batch, new Date(nowMs).toISOString());
  return jsonResponse({ results });
}

export async function handleV2CheckInOwnerRequest(
  request: Request,
  sql: SqlStorage | undefined,
  nowMs: number,
): Promise<Response> {
  if (request.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405);
  if (sql === undefined) return jsonResponse({ error: "storage_unavailable" }, 503);
  const parsed = OwnerBodySchema.safeParse(await readJson(request));
  if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400);
  sql.exec(OWNER_TABLE_SQL);
  if (parsed.data.action === "verify") {
    return jsonResponse({ verdict: verifyOwner(sql, parsed.data.deviceId, parsed.data.tokenDigest, parsed.data.userId) });
  }
  if (parsed.data.userId === undefined) return jsonResponse({ ok: true });
  return claimOwner(sql, parsed.data.deviceId, parsed.data.userId, parsed.data.tokenDigest, nowMs);
}

export function storeV2CheckIns(
  sql: SqlStorage,
  batch: CheckInOutboxBatchRequest,
  appliedAt: string,
): readonly StoredV2CheckInResult[] {
  sql.exec(CHECK_IN_TABLE_SQL);
  return batch.entries.map((entry) => storeV2CheckIn(sql, batch.deviceId, entry, appliedAt));
}

function storeV2CheckIn(
  sql: SqlStorage,
  deviceId: string,
  entry: CheckInOutboxEntry,
  appliedAt: string,
): StoredV2CheckInResult {
  const write = sql.exec(
    "INSERT OR IGNORE INTO v2_check_ins (device_id, entry_id, payload_json, applied_at) VALUES (?, ?, ?, ?)",
    deviceId,
    entry.entryId,
    JSON.stringify(entry),
    appliedAt,
  );
  return { entryId: entry.entryId, status: write.rowsWritten > 0 ? "accepted" : "already_applied" };
}

function authorizeDevice(
  sql: SqlStorage,
  deviceId: string,
  access: V2GuestAccess,
  nowMs: number,
): "allowed" | "unauthenticated" | "forbidden" {
  const owner = selectOwner(sql, deviceId);
  if (owner === undefined) {
    const decision = authorizeFirst(access);
    if (decision !== "allowed") return decision;
    sql.exec(
      "INSERT INTO v2_check_in_owners (device_id, owner_digest, claimed_user_id, created_at) VALUES (?, ?, ?, ?)",
      deviceId, access.tokenDigest ?? null, access.userId ?? null, new Date(nowMs).toISOString(),
    );
    return "allowed";
  }
  return authorizeOwner({ tokenDigest: owner.owner_digest ?? undefined, userId: owner.claimed_user_id ?? undefined }, access);
}

function verifyOwner(
  sql: SqlStorage,
  deviceId: string,
  tokenDigest: string | undefined,
  userId: string | undefined,
): "match" | "unbound" | "denied" {
  const owner = selectOwner(sql, deviceId);
  if (owner === undefined) return "unbound";
  if (tokenDigest === undefined || owner.owner_digest === null) return "denied";
  if (!constantTimeEqual(owner.owner_digest, tokenDigest)) return "denied";
  if (owner.claimed_user_id !== null && owner.claimed_user_id !== userId) return "denied";
  return "match";
}

function claimOwner(
  sql: SqlStorage,
  deviceId: string,
  userId: string,
  tokenDigest: string | undefined,
  nowMs: number,
): Response {
  const owner = selectOwner(sql, deviceId);
  if (owner === undefined) {
    sql.exec(
      "INSERT INTO v2_check_in_owners (device_id, owner_digest, claimed_user_id, created_at) VALUES (?, ?, ?, ?)",
      deviceId, tokenDigest ?? null, userId, new Date(nowMs).toISOString(),
    );
    return jsonResponse({ ok: true });
  }
  if (owner.claimed_user_id !== null && owner.claimed_user_id !== userId) {
    return jsonResponse({ reason: "forbidden" }, 403);
  }
  const write = sql.exec(
    "UPDATE v2_check_in_owners SET claimed_user_id = ? WHERE device_id = ? AND (claimed_user_id IS NULL OR claimed_user_id = ?)",
    userId, deviceId, userId,
  );
  if (write.rowsWritten === 0) return jsonResponse({ reason: "forbidden" }, 403);
  return jsonResponse({ ok: true });
}

function selectOwner(sql: SqlStorage, deviceId: string): OwnerRow | undefined {
  const cursor = sql.exec("SELECT owner_digest, claimed_user_id FROM v2_check_in_owners WHERE device_id = ?", deviceId);
  const rows = cursor.toArray() as unknown as OwnerRow[];
  return rows[0];
}

function accessOf(access: z.infer<typeof AccessSchema> | undefined): V2GuestAccess {
  return { tokenDigest: access?.tokenDigest, userId: access?.userId };
}

function accessDenied(decision: "allowed" | "unauthenticated" | "forbidden"): Response {
  const reason = decision === "unauthenticated" ? "unauthenticated" : "forbidden";
  return jsonResponse({ reason }, reason === "unauthenticated" ? 401 : 403);
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });
}

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}
