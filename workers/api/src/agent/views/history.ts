import { historySteps } from "./history-steps.ts";
import { historyOperations } from "./history-operations.ts";
import { ChatResponseDataPart } from "@animichi/contract";
import { SessionHistoryMessage as SessionHistoryMessageShape } from "@animichi/contract/session-history-contract";
import type { GetSessionHistoryResponse, RunFailureReason, SessionHistoryMessage, SessionRunStatus } from "@animichi/contract/session-history-contract";
import { NeonStorage } from "@animichi/pi-session-neon";
import { branchTip, laneState, operationResult, type Entry, type Storage, type Session } from "@earendil-works/pi-agent-core/harness/session";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/pi-agent-core/harness/context";
import { readSelectionEntry } from "@animichi/agent/selection-entry";
import type { AdmissionDatabase } from "../admission/types.ts";
import { SecretScrub } from "../egress/secret-scrub.ts";
import { nativeFailureReason, publicFailureReason } from "./failure-reason.ts";
import { domainPayload, closurePayload, messageText, publicValue } from "./public-content.ts";
import { admissionReasons, historyCalls, historyRuns, historyToolResults } from "./history-record.ts";

export interface HistoryPage { offset: number; limit: number }
const scrub = new SecretScrub();

/** Direct native Storage reads only: browsing never constructs a harness or wakes a Durable Object.
 * The one batched admission query enriches both the singular latest run and the per-run list, however many
 * runs the session holds — a read never walks its runs one query at a time (#2004). */
export async function readNativeHistory(db: AdmissionDatabase, sessionId: string, identityId: string, page: HistoryPage): Promise<GetSessionHistoryResponse | null> {
  const owners = await db.runtime().query(db.raw.sql`SELECT user_id AS owner FROM sessions WHERE id = ${sessionId}`.returnsRow({ owner: { codecId: "pg/text@1", nullable: true } }).build());
  if (owners[0]?.owner !== identityId) return null;
  const storage = new NeonStorage(db, { sessionId });
  try {
    const admissions = await db.orm.public.AgentAdmission.where({ sessionId }).select("operationId", "rejectionReason", "kind").all();
    const history = await readHistoryStorage(storage, page, BACKGROUND_CONTEXT,
      new Set(admissions.flatMap((row) => row.kind === "model" && row.operationId !== null ? [row.operationId] : [])));
    const reasons = admissionReasons(admissions, publicFailureReason);
    return { ...history,
      run: history.run ? admittedReason(history.run, reasons) : history.run,
      runs: history.runs?.map((run) => admittedReason(run, reasons)) ?? history.runs };
  } finally { await storage.close(BACKGROUND_CONTEXT); }
}

/** A terminal run keeps the reason the business record committed; the browser never sees free text. */
export function publicRunReason(run: SessionRunStatus | null, rejectionReason: string | null | undefined): SessionRunStatus | null {
  const reason = publicFailureReason(rejectionReason);
  return run?.status === "failed" && reason ? { ...run, reason } : run;
}

function admittedReason(run: SessionRunStatus, reasons: ReadonlyMap<string, RunFailureReason>): SessionRunStatus {
  const reason = reasons.get(run.run_id);
  return run.status === "failed" && reason !== undefined ? { ...run, reason } : run;
}

export async function readHistoryStorage(storage: Storage | Session, page: HistoryPage, context: Context, admittedOperationIds: ReadonlySet<string> = new Set()): Promise<GetSessionHistoryResponse> {
  const tip = await storage.getValue(branchTip("main"), context);
  const entries = tip?.value ? await storage.scanBranch({ start: tip.value, order: "oldestFirst" }, context) : [];
  const operations = await historyOperations(storage, entries, context);
  const retried = retriedRuns(historyItems(entries, operations.byEntry), operations.unfinished);
  const shown = entries.filter((entry) => !retried.has(operations.byEntry.get(entry.id) ?? ""));
  const all = historyItems(shown, operations.byEntry);
  const next = page.offset + page.limit;
  // The per-turn record is session-wide and unfolder: retried or failed runs keep their tool results, their
  // usage rows and their outcomes even though the transcript hides the asking they belong to.
  const state = (await storage.getValue(laneState("main"), context))?.value;
  return { messages: all.slice(page.offset, next).map((item) => item.message), revision: entries.at(-1)?.seq ?? 0,
    next_offset: all.length > next && next <= 1000 ? next : null, run: await historyRun(storage, context), steps: historySteps(shown, pageEntries(shown, all, page)),
    tool_results: historyToolResults(entries, operations.byEntry, scrub),
    calls: await historyCalls(storage, entries, operations.byEntry, context),
    runs: historyRuns(operations.active, operations.results, state, entries, operations.byEntry, admittedOperationIds) };
}

/** The rows these entries show, each tagged with the run that wrote it. */
function historyItems(entries: readonly Entry[], byEntry: ReadonlyMap<string, string>): HistoryItem[] {
  return newestAnswers(entries.flatMap((entry) => {
    const operationId = byEntry.get(entry.id);
    return historyMessage(entry).map((message) => ({ entry, message: { ...message, ...(operationId ? { operation_id: operationId } : {}) } }));
  }));
}

/** Every entry is on one page, shown or not: a page runs from its first row to the next page's, so the steps of a call
 * that said nothing are read with the rows around it. */
function pageEntries(entries: readonly Entry[], rows: readonly HistoryItem[], { offset, limit }: HistoryPage): readonly Entry[] {
  const positionOf = (row: HistoryItem | undefined) => row ? entries.indexOf(row.entry) : entries.length;
  return entries.slice(positionOf(rows[offset]), positionOf(rows[offset + limit]));
}

async function historyRun(storage: Storage | Session, context: Context): Promise<SessionRunStatus | null> {
  const state = (await storage.getValue(laneState("main"), context))?.value;
  const id = state?.currentOperationId ?? state?.lastOperationId;
  if (!id) return null;
  const result = (await storage.getValue(operationResult(id), context))?.value;
  if (!result) return { run_id: id, status: "running" };
  if (result.status === "completed") return { run_id: id, status: "succeeded" };
  return { run_id: id, status: "failed", reason: nativeFailureReason(result.status) };
}

function publicAnswer(details: unknown, timestamp: number): SessionHistoryMessage[] {
  const parsed = ChatResponseDataPart.safeParse(domainPayload(details));
  if (!parsed.success) return [];
  const { intent, status, message, data, success, ui, generated_title } = parsed.data;
  // The structured answer crosses the same scrubbed boundary the stream publishes; the internal envelope
  // (session, route_history, debug, errors) is never part of it, and the contract parse keeps it typed.
  const response_data = SessionHistoryMessageShape.shape.response_data.parse(
    publicValue({ intent, status, message, data, success: success ?? true, ui, generated_title }, scrub));
  return [{ role: "assistant", content: scrub.text(message ?? ""), response_data, created_at: new Date(timestamp).toISOString() }];
}

interface HistoryItem { entry: Entry; message: SessionHistoryMessage }
/** The open page replaces a run's answer with each newer one, whoever wrote it; history keeps the same one. */
function newestAnswers(items: HistoryItem[]): HistoryItem[] {
  const newest = new Map(items.filter(isToolAnswer).map((item) => [item.message.operation_id, item]));
  return items.filter((item) => !isToolAnswer(item) || item.message.operation_id === undefined || newest.get(item.message.operation_id) === item);
}
/** "Try again" asks a question that ended unfinished once more, in the same words; only the newest asking shows. An
 * unfinished asking's run is left out whole, what it said and the calls it made, when nothing outside that run comes
 * before the next question. A question answered, still running, or followed by another question stays. */
function retriedRuns(items: readonly HistoryItem[], unfinished: ReadonlySet<string>): ReadonlySet<string> {
  return new Set(items.flatMap((item, index) => isRetried(item, items.slice(index + 1), unfinished) ? [item.message.operation_id ?? ""] : []));
}
function isRetried({ message }: HistoryItem, after: readonly HistoryItem[], unfinished: ReadonlySet<string>): boolean {
  if (message.role !== "user" || message.operation_id === undefined || !unfinished.has(message.operation_id)) return false;
  const next = after.findIndex((item) => item.message.role === "user");
  return after[next]?.message.content === message.content && after.slice(0, next).every((item) => item.message.operation_id === message.operation_id);
}
/** A tool result only becomes a history message when it carries an answer. */
function isToolAnswer({ entry }: HistoryItem): boolean {
  return entry.type === "message" && entry.message.role === "toolResult";
}

function historyMessage(entry: Entry): SessionHistoryMessage[] {
  if (entry.type === "custom") {
    try { const selected = readSelectionEntry(entry); return selected ? publicAnswer(selected.result.response, entry.timestamp) : []; }
    catch { return []; }
  }
  if (entry.type !== "message") return [];
  const message = entry.message;
  if (message.role === "toolResult") return publicAnswer(message.toolName === "respond" && !message.isError ? message.details : closurePayload(message.details), entry.timestamp);
  if (message.role !== "user" && message.role !== "assistant") return [];
  return proseMessage(message, entry.timestamp);
}

/** What a person or the assistant said. The calls an assistant made are its own working, and a message that only makes
 * them says nothing. */
function proseMessage(message: Extract<import("@earendil-works/pi-agent-core").AgentMessage, { role: "user" | "assistant" }>, timestamp: number): SessionHistoryMessage[] {
  const content = scrub.text(messageText(message));
  return content ? [{ role: message.role, content, created_at: new Date(timestamp).toISOString(), response_data: null }] : [];
}
