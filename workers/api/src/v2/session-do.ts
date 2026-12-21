/// <reference types="@cloudflare/workers-types" />

/**
 * EdgeGuard SQLite handler for v2 Session state. One shard per session
 * (`v2-session:<sessionId>`), tables created lazily with `CREATE TABLE IF NOT
 * EXISTS` — no schema migration. Every access checks the bound capability
 * digest or claimed user before reading or mutating the stored session.
 */

import {
  GuestItineraryRequestSchema,
  ItineraryDraftPartSchema,
  SessionStreamPartV2Schema,
  type GuestItineraryRequest,
  type ItineraryDraftPart,
  type SessionStreamPartV2,
} from "@animichi/contract";
import { z } from "zod";
import {
  authorizeFirst,
  authorizeOwner,
  constantTimeEqual,
  type V2AccessDecision,
  type V2GuestAccess,
} from "./guest-token.ts";
import { replaceDraftInParts, swapSessionDraft } from "./session-swap.ts";

const SESSION_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS v2_sessions (
  session_id TEXT PRIMARY KEY,
  owner_digest TEXT,
  claimed_user_id TEXT,
  metadata_json TEXT NOT NULL,
  parts_json TEXT,
  draft_json TEXT,
  request_json TEXT,
  expires_at INTEGER NOT NULL
)`;

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

interface SessionRow {
  readonly session_id: string;
  readonly owner_digest: string | null;
  readonly claimed_user_id: string | null;
  readonly metadata_json: string;
  readonly parts_json: string | null;
  readonly draft_json: string | null;
  readonly request_json: string | null;
  readonly expires_at: number;
}

const AccessSchema = z.object({
  tokenDigest: z.string().min(1).optional(),
  userId: z.string().min(1).optional(),
}).strict();

const SessionActionSchema = z.object({
  action: z.enum(["ensure", "record", "swap", "expire", "verify", "claim"]),
  sessionId: z.string().min(1),
  access: AccessSchema.optional(),
  parts: z.array(SessionStreamPartV2Schema).optional(),
  request: GuestItineraryRequestSchema.optional(),
  groupId: z.string().min(1).optional(),
  replacementPointId: z.string().min(1).optional(),
  tokenDigest: z.string().min(1).optional(),
  userId: z.string().min(1).optional(),
  nowMs: z.number().optional(),
}).strict();

type SessionAction = z.infer<typeof SessionActionSchema>;

export async function handleV2SessionRequest(
  request: Request,
  sql: SqlStorage | undefined,
  nowMs: number,
): Promise<Response> {
  if (request.method !== "POST") return jsonResponse({ error: "method_not_allowed" }, 405);
  if (sql === undefined) return jsonResponse({ error: "storage_unavailable" }, 503);
  const parsed = SessionActionSchema.safeParse(await readJson(request));
  if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400);
  const action = { ...parsed.data, nowMs: parsed.data.nowMs ?? nowMs };
  return dispatchSessionAction(sql, action);
}

function dispatchSessionAction(sql: SqlStorage, action: SessionAction): Promise<Response> | Response {
  sql.exec(SESSION_TABLE_SQL);
  if (action.action === "verify") return Promise.resolve(jsonResponse({ verdict: verifySessionOwner(sql, action) }));
  if (action.action === "claim") return Promise.resolve(claimSessionOwner(sql, action));
  if (action.action === "expire") {
    sql.exec("UPDATE v2_sessions SET expires_at = 0, metadata_json = ? WHERE session_id = ?", updatedMetadata(action.nowMs ?? Date.now()), action.sessionId);
    return Promise.resolve(jsonResponse({ ok: true }));
  }
  if (action.action === "ensure") return Promise.resolve(ensureSession(sql, action));
  if (action.action === "record") return Promise.resolve(recordSession(sql, action));
  return Promise.resolve(swapSession(sql, action));
}

function ensureSession(sql: SqlStorage, action: SessionAction): Response {
  const row = selectSession(sql, action.sessionId);
  if (row === undefined) {
    const decision = authorizeFirst(accessOf(action));
    if (decision !== "allowed") return accessDenied(decision);
    const now = action.nowMs ?? Date.now();
    insertSession(sql, action.sessionId, accessOf(action), { createdAt: now, updatedAt: now }, now + SESSION_TTL_MS, undefined, undefined, undefined);
    return jsonResponse({ snapshot: { expired: false } });
  }
  const decision = authorizeOwner(ownerOfRow(row), accessOf(action));
  if (decision !== "allowed") return accessDenied(decision);
  return jsonResponse({
    snapshot: {
      parts: decodeParts(row.parts_json),
      ...(decodeRequest(row.request_json) === undefined ? {} : { request: decodeRequest(row.request_json) }),
      expired: (action.nowMs ?? Date.now()) >= row.expires_at,
    },
  });
}

function recordSession(sql: SqlStorage, action: SessionAction): Response {
  const parts = action.parts ?? [];
  const request = action.request;
  const row = selectSession(sql, action.sessionId);
  const now = action.nowMs ?? Date.now();
  if (row === undefined) {
    const decision = authorizeFirst(accessOf(action));
    if (decision !== "allowed") return accessDenied(decision);
    insertSession(sql, action.sessionId, accessOf(action), { createdAt: now, updatedAt: now }, now + SESSION_TTL_MS, parts, latestDraft(parts), request);
    return jsonResponse({ ok: true });
  }
  const decision = authorizeOwner(ownerOfRow(row), accessOf(action));
  if (decision !== "allowed") return accessDenied(decision);
  if (now >= row.expires_at) return sessionExpiredResponse();
  const draft = latestDraft(parts) ?? decodeDraft(row.draft_json);
  const storedRequest = request ?? decodeRequest(row.request_json);
  const metadata = metadataOf(row, now);
  sql.exec(
    "UPDATE v2_sessions SET parts_json = ?, draft_json = ?, request_json = ?, metadata_json = ? WHERE session_id = ?",
    JSON.stringify(parts), encodeDraft(draft), encodeRequest(storedRequest), JSON.stringify(metadata), action.sessionId,
  );
  return jsonResponse({ ok: true });
}

function swapSession(sql: SqlStorage, action: SessionAction): Response {
  const row = selectSession(sql, action.sessionId);
  if (row === undefined) return swapMissingSession(action);
  const decision = authorizeOwner(ownerOfRow(row), accessOf(action));
  if (decision !== "allowed") return accessDenied(decision);
  return swapExistingSession(sql, row, action);
}

function swapMissingSession(action: SessionAction): Response {
  const decision = authorizeFirst(accessOf(action));
  if (decision !== "allowed") return accessDenied(decision);
  return jsonResponse({ response: rejectedSwap(action) });
}

function swapExistingSession(sql: SqlStorage, row: SessionRow, action: SessionAction): Response {
  const now = action.nowMs ?? Date.now();
  if (now >= row.expires_at) return sessionExpiredResponse();
  const parts = decodeParts(row.parts_json);
  const draft = decodeDraft(row.draft_json) ?? latestDraft(parts ?? []);
  const outcome = swapSessionDraft(action.sessionId, draft, action.groupId ?? "", action.replacementPointId ?? "");
  if (outcome.response.outcome !== "swapped" || outcome.draft === undefined) return jsonResponse({ response: outcome.response });
  persistSwap(sql, row, action, outcome.draft, parts, now);
  return jsonResponse({ response: outcome.response });
}

function persistSwap(
  sql: SqlStorage,
  row: SessionRow,
  action: SessionAction,
  draft: ItineraryDraftPart,
  parts: readonly SessionStreamPartV2[] | undefined,
  now: number,
): void {
  const updated = replaceDraftInParts(parts, draft);
  sql.exec(
    "UPDATE v2_sessions SET parts_json = ?, draft_json = ?, metadata_json = ? WHERE session_id = ?",
    updated === undefined ? null : JSON.stringify(updated), encodeDraft(draft), JSON.stringify(metadataOf(row, now)), action.sessionId,
  );
}

function rejectedSwap(action: SessionAction): unknown {
  return swapSessionDraft(action.sessionId, undefined, action.groupId ?? "", action.replacementPointId ?? "").response;
}

function claimSessionOwner(sql: SqlStorage, action: SessionAction): Response {
  if (action.userId === undefined) return jsonResponse({ ok: true });
  const row = selectSession(sql, action.sessionId);
  if (row === undefined) return jsonResponse({ reason: "forbidden" }, 403);
  if (row.claimed_user_id !== null && row.claimed_user_id !== action.userId) {
    return jsonResponse({ reason: "forbidden" }, 403);
  }
  const write = sql.exec(
    "UPDATE v2_sessions SET claimed_user_id = ? WHERE session_id = ? AND (claimed_user_id IS NULL OR claimed_user_id = ?)",
    action.userId, action.sessionId, action.userId,
  );
  if (write.rowsWritten === 0) return jsonResponse({ reason: "forbidden" }, 403);
  return jsonResponse({ ok: true });
}

function verifySessionOwner(sql: SqlStorage, action: SessionAction): "match" | "unbound" | "denied" {
  const row = selectSession(sql, action.sessionId);
  if (row === undefined) return "unbound";
  if (action.tokenDigest === undefined || row.owner_digest === null) return "denied";
  if (!constantTimeEqual(row.owner_digest, action.tokenDigest)) return "denied";
  if (row.claimed_user_id !== null && row.claimed_user_id !== action.userId) return "denied";
  return "match";
}

function selectSession(sql: SqlStorage, sessionId: string): SessionRow | undefined {
  const cursor = sql.exec(
    "SELECT session_id, owner_digest, claimed_user_id, metadata_json, parts_json, draft_json, request_json, expires_at FROM v2_sessions WHERE session_id = ?",
    sessionId,
  );
  const rows = cursor.toArray() as unknown as SessionRow[];
  return rows[0];
}

function insertSession(
  sql: SqlStorage,
  sessionId: string,
  access: V2GuestAccess,
  metadata: { createdAt: number; updatedAt: number },
  expiresAt: number,
  parts: readonly SessionStreamPartV2[] | undefined,
  draft: ItineraryDraftPart | undefined,
  request: GuestItineraryRequest | undefined,
): void {
  sql.exec(
    "INSERT INTO v2_sessions (session_id, owner_digest, claimed_user_id, metadata_json, parts_json, draft_json, request_json, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    sessionId,
    access.tokenDigest ?? null,
    access.userId ?? null,
    JSON.stringify({ createdAt: new Date(metadata.createdAt).toISOString(), updatedAt: new Date(metadata.updatedAt).toISOString() }),
    parts === undefined ? null : JSON.stringify(parts),
    encodeDraft(draft),
    encodeRequest(request),
    expiresAt,
  );
}

function metadataOf(row: SessionRow, nowMs: number): { createdAt: string; updatedAt: string } {
  const createdAt = createdAtOf(row.metadata_json, nowMs);
  return { createdAt, updatedAt: new Date(nowMs).toISOString() };
}

function createdAtOf(metadataJson: string, fallbackMs: number): string {
  try {
    const parsed = JSON.parse(metadataJson) as { createdAt?: unknown };
    return typeof parsed.createdAt === "string" ? parsed.createdAt : new Date(fallbackMs).toISOString();
  } catch {
    return new Date(fallbackMs).toISOString();
  }
}

function updatedMetadata(nowMs: number): string {
  return JSON.stringify({ createdAt: new Date(nowMs).toISOString(), updatedAt: new Date(nowMs).toISOString() });
}

function accessOf(action: SessionAction): V2GuestAccess {
  return { tokenDigest: action.access?.tokenDigest, userId: action.access?.userId };
}

function ownerOfRow(row: SessionRow): { tokenDigest: string | undefined; userId: string | undefined } {
  return { tokenDigest: row.owner_digest ?? undefined, userId: row.claimed_user_id ?? undefined };
}

function latestDraft(parts: readonly SessionStreamPartV2[]): ItineraryDraftPart | undefined {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index];
    if (part?.type === "itinerary_draft") return part;
  }
  return undefined;
}

function decodeParts(json: string | null): readonly SessionStreamPartV2[] | undefined {
  if (json === null) return undefined;
  try {
    const parsed = z.array(SessionStreamPartV2Schema).safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function decodeDraft(json: string | null): ItineraryDraftPart | undefined {
  if (json === null) return undefined;
  try {
    const parsed = ItineraryDraftPartSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function decodeRequest(json: string | null): GuestItineraryRequest | undefined {
  if (json === null) return undefined;
  try {
    const parsed = GuestItineraryRequestSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function encodeDraft(draft: ItineraryDraftPart | undefined): string | null {
  return draft === undefined ? null : JSON.stringify(draft);
}

function encodeRequest(request: GuestItineraryRequest | undefined): string | null {
  return request === undefined ? null : JSON.stringify(request);
}

function sessionExpiredResponse(): Response {
  return jsonResponse({ ok: false, expired: true }, 410);
}

function accessDenied(decision: V2AccessDecision): Response {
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
