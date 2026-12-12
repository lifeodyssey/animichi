/**
 * The read-only per-turn record projection (#2004) — the one reader of what pi
 * already persists, shared by the conversation history read and reusable by
 * the run read without duplicating usage or answer aggregation. Nothing here
 * writes: every input is a scanned entry list, a usage scan or an admission
 * row, and every output is scrubbed through the same boundary the stream
 * uses, so internal handles, credentials and other lanes never cross it.
 */
import type { RunFailureReason, SessionHistoryCall, SessionHistoryToolResult, SessionRunStatus } from "@animichi/contract/session-history-contract";
import type { Entry, LaneState, OperationMeta, OperationResultRecord, Session, Storage } from "@earendil-works/pi-agent-core/harness/session";
import type { Context } from "@earendil-works/pi-agent-core/harness/context";
import type { UsageRow } from "@earendil-works/pi-agent-core/harness/session";
import type { SecretScrub } from "../egress/secret-scrub.ts";
import { domainPayload, publicValue } from "./public-content.ts";
import { nativeFailureReason } from "./failure-reason.ts";

/** Every tool result on the branch — executed calls and pre-execution error results alike. */
export function historyToolResults(entries: readonly Entry[], byEntry: ReadonlyMap<string, string>, scrub: SecretScrub): SessionHistoryToolResult[] {
  return entries.flatMap((entry) => {
    if (entry.type !== "message" || entry.message.role !== "toolResult") return [];
    const { toolCallId, toolName, isError } = entry.message;
    return [{ run_id: byEntry.get(entry.id) ?? null, entry_id: entry.id, seq: entry.seq, tool_call_id: toolCallId,
      tool_name: toolName, is_error: isError, result: publicToolResult(entry, scrub) }];
  });
}

/** The scrubbed domain payload as JSON text, never the raw content text — it carries internal reference handles. */
function publicToolResult(entry: Extract<Entry, { type: "message" }>, scrub: SecretScrub): string | null {
  if (entry.message.role !== "toolResult") return null;
  const details: unknown = entry.message.details;
  if (entry.message.isError || details === undefined) return null;
  return JSON.stringify(publicValue(domainPayload(details), scrub));
}

/**
 * Per-call, never cumulative usage: one output row per recorded usage row joined to a message entry of this
 * branch. Rows without an entry, rows of other branches, adjustment rows and rows hanging on compaction or
 * custom entries are dropped — compaction writes usage without an entry or on non-message entries.
 * `null` marks a reader without the scanUsage capability, distinct from a branch that recorded nothing.
 */
export async function historyCalls(storage: Storage | Session, entries: readonly Entry[], byEntry: ReadonlyMap<string, string>, context: Context): Promise<SessionHistoryCall[] | null> {
  if (!("scanUsage" in storage) || typeof storage.scanUsage !== "function") return null;
  const rows = await storage.scanUsage({ order: "asc" }, context);
  const byId = new Map(entries.flatMap((entry) => entry.type === "message" ? [[entry.id, entry] as const] : []));
  return rows.flatMap((row) => historyCall(row, byId, byEntry));
}

function historyCall(row: UsageRow, byId: ReadonlyMap<string, Extract<Entry, { type: "message" }>>, byEntry: ReadonlyMap<string, string>): SessionHistoryCall[] {
  if (row.adjustment || row.entryId === undefined) return [];
  const entry = byId.get(row.entryId);
  if (!entry) return [];
  const usage = { input: row.usage.input, output: row.usage.output, cache_read: row.usage.cacheRead,
    cache_write: row.usage.cacheWrite, total_tokens: row.usage.totalTokens, cost: row.usage.cost.total };
  const base = { run_id: byEntry.get(entry.id) ?? null, entry_id: entry.id, seq: row.seq, usage };
  const message = entry.message;
  if (message.role === "assistant") return [{ ...base, kind: "assistant", provider: message.provider, model: message.model }];
  if (message.role !== "toolResult") return [];
  return [{ ...base, kind: "tool", tool_name: message.toolName, provider: detailIdentity(message.details, "provider"), model: detailIdentity(message.details, "model") }];
}

/** The model identity a tool persisted next to its payer, or null on rows older than that record. */
function detailIdentity(details: unknown, field: "provider" | "model"): string | null {
  if (typeof details !== "object" || details === null) return null;
  const value: unknown = (details as Record<string, unknown>)[field];
  return typeof value === "string" && value.length > 0 ? value : null;
}

interface ClaimedRun { operationId: string; startedAt: number; firstSeq: number | null; run: SessionRunStatus }

/**
 * The status and failure reason of every `"main"`-lane run, active ones last.
 * `OperationResultRecord` carries no lane field and metadata is deleted on terminal commit, so a terminal
 * result counts as a `"main"` run only when it claimed entries of this branch, when it is the lane's latest
 * operation, or when admission recorded it as a model operation — every admitted model operation runs on
 * `"main"`. A result seen mid-commit in both scans supersedes its active metadata.
 */
export function historyRuns(active: readonly OperationMeta[], results: readonly OperationResultRecord[], state: LaneState | undefined,
  entries: readonly Entry[], byEntry: ReadonlyMap<string, string>, admittedIds: ReadonlySet<string>): SessionRunStatus[] {
  const firstSeq = new Map<string, number>();
  for (const entry of entries) {
    const operationId = byEntry.get(entry.id);
    if (operationId !== undefined && (firstSeq.get(operationId) ?? Infinity) > entry.seq) firstSeq.set(operationId, entry.seq);
  }
  const claimed = new Set([...byEntry.values()]);
  const terminal = results.filter((result) => claimed.has(result.operationId) || state?.lastOperationId === result.operationId || admittedIds.has(result.operationId));
  const terminalIds = new Set(terminal.map((result) => result.operationId));
  const live = active.filter((meta) => meta.lane === "main" && meta.intent.kind === "run" && !terminalIds.has(meta.operationId));
  const finished: ClaimedRun[] = terminal.map((result) => ({ operationId: result.operationId, startedAt: result.startedAt,
    firstSeq: firstSeq.get(result.operationId) ?? null, run: terminalRun(result) }));
  const running: ClaimedRun[] = live.map((meta) => ({ operationId: meta.operationId, startedAt: meta.startedAt,
    firstSeq: firstSeq.get(meta.operationId) ?? null, run: { run_id: meta.operationId, status: "running" } }));
  return [...finished.sort(compareRuns), ...running.sort(compareRuns)].map((claimedRun) => claimedRun.run);
}

function compareRuns(left: ClaimedRun, right: ClaimedRun): number {
  return left.startedAt - right.startedAt || (left.firstSeq ?? Number.MAX_SAFE_INTEGER) - (right.firstSeq ?? Number.MAX_SAFE_INTEGER)
    || left.operationId.localeCompare(right.operationId);
}

/** Only a result is an ending: a completed operation succeeded, every other terminal status failed. */
function terminalRun(result: OperationResultRecord): SessionRunStatus {
  if (result.status === "completed") return { run_id: result.operationId, status: "succeeded" };
  return { run_id: result.operationId, status: "failed", reason: nativeFailureReason(result.status) };
}

/** The business record's reason, when the published vocabulary has a word for it, replaces the native one. */
export function admissionReasons(rows: readonly { operationId: string | null; rejectionReason: string | null }[], publicReason: (reason: string | null | undefined) => RunFailureReason | undefined): ReadonlyMap<string, RunFailureReason> {
  return new Map(rows.flatMap((row) => {
    const reason = publicReason(row.rejectionReason);
    return row.operationId !== null && reason !== undefined ? [[row.operationId, reason] as const] : [];
  }));
}
