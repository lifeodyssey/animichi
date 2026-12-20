/// <reference types="@cloudflare/workers-types" />

/**
 * EdgeGuard SQLite handler for idempotent guest-draft claims. The table is
 * keyed by `(user_id, device_id, guest_draft_id)`; an existing row wins over
 * the caller's candidate route id so retries return the same claimed route.
 */

import { z } from "zod";
import { V2_GUEST_CLAIM_PATH, type V2GuestClaimRecord } from "./guest-claim-store.ts";

const CLAIM_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS v2_guest_claims (
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  guest_draft_id TEXT NOT NULL,
  claimed_route_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, device_id, guest_draft_id)
)`;

interface ClaimRow {
  readonly user_id: string;
  readonly device_id: string;
  readonly guest_draft_id: string;
  readonly claimed_route_id: string;
  readonly created_at: string;
}

const ClaimActionSchema = z.object({
  action: z.enum(["lookup", "claim"]),
  userId: z.string().min(1),
  deviceId: z.string().min(1),
  guestDraftId: z.string().min(1),
  claimedRouteId: z.string().min(1).optional(),
  nowMs: z.number().optional(),
}).strict();

export async function handleV2GuestClaimRequest(
  request: Request,
  sql: SqlStorage | undefined,
  nowMs: number,
): Promise<Response> {
  if (request.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405);
  if (sql === undefined) return jsonResponse({ error: "storage_unavailable" }, 503);
  const parsed = ClaimActionSchema.safeParse(await readJson(request));
  if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400);
  sql.exec(CLAIM_TABLE_SQL);
  const action = parsed.data;
  if (action.action === "claim" && action.claimedRouteId !== undefined) {
    sql.exec(
      "INSERT OR IGNORE INTO v2_guest_claims (user_id, device_id, guest_draft_id, claimed_route_id, created_at) VALUES (?, ?, ?, ?, ?)",
      action.userId, action.deviceId, action.guestDraftId, action.claimedRouteId,
      new Date(action.nowMs ?? nowMs).toISOString(),
    );
  }
  const record = selectClaim(sql, action.userId, action.deviceId, action.guestDraftId);
  return jsonResponse({ record: record ?? null });
}

function selectClaim(
  sql: SqlStorage,
  userId: string,
  deviceId: string,
  guestDraftId: string,
): V2GuestClaimRecord | undefined {
  const cursor = sql.exec(
    "SELECT user_id, device_id, guest_draft_id, claimed_route_id, created_at FROM v2_guest_claims WHERE user_id = ? AND device_id = ? AND guest_draft_id = ?",
    userId, deviceId, guestDraftId,
  );
  const rows = cursor.toArray() as unknown as ClaimRow[];
  const row = rows[0];
  if (row === undefined) return undefined;
  return {
    userId: row.user_id,
    deviceId: row.device_id,
    guestDraftId: row.guest_draft_id,
    claimedRouteId: row.claimed_route_id,
    createdAt: row.created_at,
  };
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

export { V2_GUEST_CLAIM_PATH };
