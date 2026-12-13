/**
 * The read-only per-turn record projection (#2004) — the one reader of what pi
 * already persists, shared by the conversation history read and reusable by
 * the run read without duplicating usage or answer aggregation. Nothing here
 * writes: every input is a scanned entry list, a usage scan or an admission
 * row, and every output is scrubbed through the same boundary the stream
 * uses, so internal handles, credentials and other lanes never cross it.
 */
import { readSelectionEntry } from "@animichi/agent/selection-entry";
import { ChatResponseDataPart } from "@animichi/contract";
import { SessionHistoryMessage as SessionHistoryMessageShape } from "@animichi/contract/session-history-contract";
import type { RunFailureReason, SessionHistoryCall, SessionHistoryMessage, SessionHistoryToolResult, SessionRunStatus } from "@animichi/contract/session-history-contract";
import type { Entry, LaneState, OperationMeta, OperationResultRecord, Session, Storage } from "@earendil-works/pi-agent-core/harness/session";
import type { Context } from "@earendil-works/pi-agent-core/harness/context";
import type { UsageRow } from "@earendil-works/pi-agent-core/harness/session";
import type { SecretScrub } from "../egress/secret-scrub.ts";
import { closurePayload, domainPayload, publicValue } from "./public-content.ts";
import { nativeFailureReason } from "./failure-reason.ts";

/** Every tool result on the branch — executed calls and pre-execution error results alike. */
export function historyToolResults(entries: readonly Entry[], byEntry: ReadonlyMap<string, string>, scrub: SecretScrub): SessionHistoryToolResult[] {
  return entries.flatMap((entry) => {
    if (entry.type !== "message" || entry.message.role !== "toolResult") return [];
    const { toolCallId, toolName, isError } = entry.message;
    // The provider chose the call's id and name: they are strings a diagnostic can shape, so they cross
    // the same shape-scrubbed boundary as every payload string, identity fields or not.
    return [{ run_id: byEntry.get(entry.id) ?? null, entry_id: entry.id, seq: entry.seq, tool_call_id: scrub.text(toolCallId),
      tool_name: scrub.text(toolName), is_error: isError, result: publicToolResult(entry, scrub) }];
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
export async function historyCalls(storage: Storage | Session, entries: readonly Entry[], byEntry: ReadonlyMap<string, string>, context: Context, scrub: SecretScrub): Promise<SessionHistoryCall[] | null> {
  if (!("scanUsage" in storage) || typeof storage.scanUsage !== "function") return null;
  const rows = await storage.scanUsage({ order: "asc" }, context);
  const byId = new Map(entries.flatMap((entry) => entry.type === "message" ? [[entry.id, entry] as const] : []));
  return rows.flatMap((row) => historyCall(row, byId, byEntry, scrub));
}

function historyCall(row: UsageRow, byId: ReadonlyMap<string, Extract<Entry, { type: "message" }>>, byEntry: ReadonlyMap<string, string>, scrub: SecretScrub): SessionHistoryCall[] {
  if (row.adjustment || row.entryId === undefined) return [];
  const entry = byId.get(row.entryId);
  if (!entry) return [];
  const usage = { input: row.usage.input, output: row.usage.output, cache_read: row.usage.cacheRead,
    cache_write: row.usage.cacheWrite, total_tokens: row.usage.totalTokens, cost: row.usage.cost.total };
  const base = { run_id: byEntry.get(entry.id) ?? null, entry_id: entry.id, seq: row.seq, usage };
  const message = entry.message;
  if (message.role === "assistant") return [{ ...base, kind: "assistant", provider: scrub.text(message.provider), model: scrub.text(message.model) }];
  if (message.role !== "toolResult") return [];
  return [{ ...base, kind: "tool" as const, tool_name: scrub.text(message.toolName),
    provider: detailIdentity(message.details, "provider", scrub), model: detailIdentity(message.details, "model", scrub) }];
}

/** The model identity a tool persisted next to its payer, or null on rows older than that record. */
function detailIdentity(details: unknown, field: "provider" | "model", scrub: SecretScrub): string | null {
  if (typeof details !== "object" || details === null) return null;
  const value: unknown = (details as Record<string, unknown>)[field];
  return typeof value === "string" && value.length > 0 ? scrub.text(value) : null;
}

interface ClaimedRun { operationId: string; startedAt: number; firstSeq: number | null; run: SessionRunStatus }

/**
 * The status and failure reason of every `"main"`-lane run, active ones last.
 * `OperationResultRecord` carries no lane field and metadata is deleted on terminal commit, so a terminal
 * result counts as a `"main"` run only when it claimed entries of this branch, when it is the lane's latest
 * operation, when admission recorded it as a model operation — every admitted model operation runs on
 * `"main"` — or when the same read saw its `"main"` metadata, which is attribution enough: a run caught
 * mid-commit between the metadata and result scans must still end terminal, never echo as running. A
 * result seen in both scans supersedes its active metadata and is emitted once.
 */
export function historyRuns(active: readonly OperationMeta[], results: readonly OperationResultRecord[], state: LaneState | undefined,
  entries: readonly Entry[], byEntry: ReadonlyMap<string, string>, admittedIds: ReadonlySet<string>): SessionRunStatus[] {
  const firstSeq = new Map<string, number>();
  for (const entry of entries) {
    const operationId = byEntry.get(entry.id);
    if (operationId !== undefined && (firstSeq.get(operationId) ?? Infinity) > entry.seq) firstSeq.set(operationId, entry.seq);
  }
  const claimed = new Set([...byEntry.values()]);
  const mainMetaIds = new Set(active.map((meta) => meta.operationId));
  const terminal = results.filter((result) => claimed.has(result.operationId) || state?.lastOperationId === result.operationId
    || admittedIds.has(result.operationId) || mainMetaIds.has(result.operationId));
  const terminalIds = new Set(terminal.map((result) => result.operationId));
  const live = active.filter((meta) => meta.lane === "main" && meta.intent.kind === "run" && !terminalIds.has(meta.operationId));
  const finished: ClaimedRun[] = terminal.map((result) => ({ operationId: result.operationId, startedAt: result.startedAt,
    firstSeq: firstSeq.get(result.operationId) ?? null, run: runStatusOf(result.operationId, result) }));
  const running: ClaimedRun[] = live.map((meta) => ({ operationId: meta.operationId, startedAt: meta.startedAt,
    firstSeq: firstSeq.get(meta.operationId) ?? null, run: { run_id: meta.operationId, status: "running" } }));
  return [...finished.sort(compareRuns), ...running.sort(compareRuns)].map((claimedRun) => claimedRun.run);
}

function compareRuns(left: ClaimedRun, right: ClaimedRun): number {
  return left.startedAt - right.startedAt || (left.firstSeq ?? Number.MAX_SAFE_INTEGER) - (right.firstSeq ?? Number.MAX_SAFE_INTEGER)
    || left.operationId.localeCompare(right.operationId);
}

/** Only a result is an ending: a completed operation succeeded, every other terminal status failed.
 * The one production status mapping, shared by the per-run list and the singular latest-run read. */
export function runStatusOf(operationId: string, result: OperationResultRecord | undefined): SessionRunStatus {
  if (!result) return { run_id: operationId, status: "running" };
  if (result.status === "completed") return { run_id: operationId, status: "succeeded" };
  return { run_id: operationId, status: "failed", reason: nativeFailureReason(result.status) };
}

/** A terminal run keeps the reason the business record committed; the browser never sees free text. */
export function withAdmissionReason(run: SessionRunStatus, reasons: ReadonlyMap<string, RunFailureReason>): SessionRunStatus {
  const reason = reasons.get(run.run_id);
  return run.status === "failed" && reason !== undefined ? { ...run, reason } : run;
}

/** Answers in branch order, before retry folding or pagination. Within a run, newer tool answers replace older ones. */
export function historyAnswers(entries: readonly Entry[], byEntry: ReadonlyMap<string, string>, scrub: SecretScrub): ReadonlyMap<Entry, SessionHistoryMessage> {
  const answers = new Map<Entry, SessionHistoryMessage>();
  const latestToolAnswer = new Map<string, Entry>();
  for (const entry of entries) {
    const answer = historyAnswer(entry, scrub);
    if (!answer) continue;
    const operationId = byEntry.get(entry.id);
    if (operationId && entry.type === "message") {
      answers.delete(latestToolAnswer.get(operationId) ?? entry);
      latestToolAnswer.set(operationId, entry);
    }
    answers.set(entry, operationId ? { ...answer, operation_id: operationId } : answer);
  }
  return answers;
}

function answerPayload(entry: Entry): unknown {
  if (entry.type === "custom") {
    try { return readSelectionEntry(entry)?.result.response; }
    catch { return undefined; }
  }
  if (entry.type !== "message" || entry.message.role !== "toolResult") return undefined;
  const { toolName, isError, details } = entry.message;
  return toolName === "respond" && !isError ? details : closurePayload(details);
}

function historyAnswer(entry: Entry, scrub: SecretScrub): SessionHistoryMessage | undefined {
  const details = answerPayload(entry);
  if (details === undefined) return undefined;
  const parsed = ChatResponseDataPart.safeParse(domainPayload(details));
  if (!parsed.success) return undefined;
  const { intent, status, message, data, success, ui, generated_title } = parsed.data;
  const response_data = SessionHistoryMessageShape.shape.response_data.parse(
    publicValue({ intent, status, message, data, success: success ?? true, ui, generated_title }, scrub));
  return { role: "assistant", content: scrub.text(message ?? ""), response_data, created_at: new Date(entry.timestamp).toISOString() };
}

/** The business record's reason, when the published vocabulary has a word for it, replaces the native one. */
export function admissionReasons(rows: readonly { operationId: string | null; rejectionReason: string | null }[], publicReason: (reason: string | null | undefined) => RunFailureReason | undefined): ReadonlyMap<string, RunFailureReason> {
  return new Map(rows.flatMap((row) => {
    const reason = publicReason(row.rejectionReason);
    return row.operationId !== null && reason !== undefined ? [[row.operationId, reason] as const] : [];
  }));
}
