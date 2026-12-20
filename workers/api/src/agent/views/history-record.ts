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
import { sanitizePersistedOriginUrls } from "@animichi/contract/anitabi-display";
import { SessionHistoryMessage as SessionHistoryMessageShape } from "@animichi/contract/session-history-contract";
import type { RunFailureReason, SessionHistoryCall, SessionHistoryMessage, SessionHistoryToolResult, SessionRunStatus } from "@animichi/contract/session-history-contract";
import type { Entry, LaneState, OperationResultRecord, Session, Storage, UsageRow } from "@earendil-works/pi-agent-core/harness/session";
import type { Context } from "@earendil-works/pi-agent-core/harness/context";
import type { SecretScrub } from "../egress/secret-scrub.ts";
import { closurePayload, domainPayload, publicAnswerFields, publicValue } from "./public-content.ts";
import { nativeFailureReason, publicFailureReason } from "./failure-reason.ts";
import type { HistoryOperations } from "./history-operations.ts";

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
  const payload = sanitizePersistedOriginUrls(domainPayload(details));
  if (entry.message.toolName !== "respond") return JSON.stringify(publicValue(payload, scrub));
  const answer = ChatResponseDataPart.safeParse(payload);
  return JSON.stringify(publicValue(answer.success ? publicAnswerFields(answer.data) : null, scrub));
}

/**
 * Per-call, never cumulative usage: one output row per recorded usage row joined to a message entry of this
 * branch. Rows without an entry, rows of other branches, adjustment rows and rows hanging on compaction or
 * custom entries are dropped — compaction writes usage without an entry or on non-message entries.
 * `null` marks a reader without the scanUsage capability, distinct from a branch that recorded nothing.
 */
/** Read raw usage rows once when the reader supports `scanUsage`, else null. */
export async function readUsageRows(storage: Storage | Session, context: Context): Promise<readonly UsageRow[] | null> {
  if (!("scanUsage" in storage) || typeof storage.scanUsage !== "function") return null;
  return storage.scanUsage({ order: "asc" }, context);
}

/** Project pre-fetched usage rows onto per-call history entries. */
export function historyCallsFromRows(
  rows: readonly UsageRow[] | null,
  entries: readonly Entry[],
  byEntry: ReadonlyMap<string, string>,
  scrub: SecretScrub,
): SessionHistoryCall[] | null {
  if (rows === null) return null;
  const byId = new Map(entries.flatMap((entry) => entry.type === "message" ? [[entry.id, entry] as const] : []));
  return rows.flatMap((row) => historyCall(row, byId, byEntry, scrub));
}

export async function historyCalls(storage: Storage | Session, entries: readonly Entry[], byEntry: ReadonlyMap<string, string>, context: Context, scrub: SecretScrub): Promise<SessionHistoryCall[] | null> {
  return historyCallsFromRows(await readUsageRows(storage, context), entries, byEntry, scrub);
}

type MessageEntry = Extract<Entry, { type: "message" }>;

function historyCall(row: UsageRow, byId: ReadonlyMap<string, MessageEntry>, byEntry: ReadonlyMap<string, string>, scrub: SecretScrub): SessionHistoryCall[] {
  if (row.adjustment || row.entryId === undefined) return [];
  const entry = byId.get(row.entryId);
  if (!entry) return [];
  const identity = callIdentity(entry.message, scrub);
  if (!identity) return [];
  return [{ run_id: byEntry.get(entry.id) ?? null, entry_id: entry.id, seq: row.seq, usage: usageOf(row.usage), ...identity }];
}

function callIdentity(message: MessageEntry["message"], scrub: SecretScrub): Pick<SessionHistoryCall, "kind" | "tool_name" | "provider" | "model"> | undefined {
  if (message.role === "assistant") return { kind: "assistant", provider: scrub.text(message.provider), model: scrub.text(message.model) };
  if (message.role !== "toolResult") return undefined;
  return { kind: "tool", tool_name: scrub.text(message.toolName),
    provider: detailIdentity(message.details, "provider", scrub), model: detailIdentity(message.details, "model", scrub) };
}

function usageOf(usage: UsageRow["usage"]) {
  return { input: usage.input, output: usage.output, cache_read: usage.cacheRead,
    cache_write: usage.cacheWrite, total_tokens: usage.totalTokens, cost: usage.cost.total };
}

/** The model identity a tool persisted next to its payer, or null on rows older than that record. */
function detailIdentity(details: unknown, field: "provider" | "model", scrub: SecretScrub): string | null {
  if (typeof details !== "object" || details === null) return null;
  const value: unknown = (details as Record<string, unknown>)[field];
  return typeof value === "string" && value.length > 0 ? scrub.text(value) : null;
}

type StoredRun = HistoryOperations["active"][number] | OperationResultRecord;

/** Runs follow start time, then first entry sequence and operation ID. */
export function historyRuns(operations: HistoryOperations, state: LaneState | undefined, admittedIds: ReadonlySet<string>): SessionRunStatus[] {
  return mainRuns(operations, state, admittedIds)
    .sort((left, right) => compareRuns(left, right, operations.firstSeq))
    .map((run) => runStatusOf(run.operationId, "status" in run ? run : undefined));
}

/** Main-lane metadata also attributes a result seen during the same read. That result supersedes it. */
function mainRuns({ active, results, firstSeq }: HistoryOperations, state: LaneState | undefined, admittedIds: ReadonlySet<string>): StoredRun[] {
  const mainIds = new Set([...firstSeq.keys(), ...admittedIds, state?.currentOperationId, state?.lastOperationId]);
  const runs = new Map<string, StoredRun>(active.map((meta) => [meta.operationId, meta]));
  for (const result of results) {
    if (mainIds.has(result.operationId) || runs.has(result.operationId)) runs.set(result.operationId, result);
  }
  return [...runs.values()];
}

function compareRuns(left: StoredRun, right: StoredRun, firstSeq: ReadonlyMap<string, number>): number {
  const sequence = (run: StoredRun) => firstSeq.get(run.operationId) ?? Number.MAX_SAFE_INTEGER;
  return left.startedAt - right.startedAt || sequence(left) - sequence(right) || left.operationId.localeCompare(right.operationId);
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
  const parsed = ChatResponseDataPart.safeParse(sanitizePersistedOriginUrls(domainPayload(details)));
  if (!parsed.success) return undefined;
  const answer = publicAnswerFields(parsed.data);
  const response_data = SessionHistoryMessageShape.shape.response_data.parse(
    publicValue({ ...answer, success: answer.success ?? true }, scrub));
  return { role: "assistant", content: scrub.text(answer.message ?? ""), response_data, created_at: new Date(entry.timestamp).toISOString(), ...selectionIdentity(entry) };
}

/** A deterministic commitment's transcript identity matches the message id its
 * settled stream opens with (selection-response.ts), so the client merges the
 * two projections of the same commitment instead of rendering it twice. Model
 * rows already carry the operation id; they never emit this key. */
function selectionIdentity(entry: Entry): { entry_id: string } | Record<string, never> {
  return entry.type === "custom" ? { entry_id: entry.id } : {};
}

export interface HistoryAdmission { operationId: string | null; rejectionReason: string | null; kind: string }

/** The business record's reason, when the published vocabulary has a word for it, replaces the native one. */
export function admissionReasons(rows: readonly HistoryAdmission[]): ReadonlyMap<string, RunFailureReason> {
  return new Map(rows.flatMap((row) => {
    const reason = publicFailureReason(row.rejectionReason);
    return row.operationId !== null && reason !== undefined ? [[row.operationId, reason] as const] : [];
  }));
}
