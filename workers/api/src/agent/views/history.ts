import { historySteps } from "./history-steps.ts";
import { historyOperations, type HistoryOperations } from "./history-operations.ts";
import { projectPilgrimage } from "@animichi/agent/tools";
import { ZodError } from "zod";
import type { GetSessionHistoryResponse, SessionHistoryMessage, SessionRunStatus } from "@animichi/contract/session-history-contract";
import { NeonStorage } from "@animichi/pi-session-neon";
import { branchTip, laneState, operationResult, type Entry, type LaneState, type Storage, type Session, type UsageRow } from "@earendil-works/pi-agent-core/harness/session";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/pi-agent-core/harness/context";
import type { AdmissionDatabase } from "../admission/types.ts";
import { SecretScrub } from "../egress/secret-scrub.ts";
import { messageText } from "./public-content.ts";
import { admissionReasons, historyAnswers, historyCallsFromRows, historyRuns, historyToolResults, readUsageRows, runStatusOf, withAdmissionReason, type HistoryAdmission } from "./history-record.ts";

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
    return await readHistoryStorage(storage, page, BACKGROUND_CONTEXT,
      () => db.orm.public.AgentAdmission.where({ sessionId }).select("operationId", "rejectionReason", "kind").all());
  } finally { await storage.close(BACKGROUND_CONTEXT); }
}

interface HistoryPageInput {
  readonly entries: readonly Entry[];
  readonly operations: HistoryOperations;
  readonly state: LaneState | undefined;
  readonly page: HistoryPage;
  readonly admittedIds: ReadonlySet<string>;
  readonly reasons: ReturnType<typeof admissionReasons>;
  readonly run: SessionRunStatus | null;
  readonly usageRows: readonly UsageRow[] | null;
}

async function readAdmissionMeta(readAdmissions?: () => PromiseLike<readonly HistoryAdmission[]>) {
  const admissions = await readAdmissions?.() ?? [];
  const admittedIds = new Set(admissions.flatMap((row) => row.kind === "model" && row.operationId !== null ? [row.operationId] : []));
  return { admittedIds, reasons: admissionReasons(admissions) };
}

function readHistoryHead(storage: Storage | Session, context: Context) {
  return Promise.all([
    storage.getValue(branchTip("main"), context),
    storage.getValue(laneState("main"), context),
    readUsageRows(storage, context),
  ]);
}

export async function readHistoryStorage(storage: Storage | Session, page: HistoryPage, context: Context, readAdmissions?: () => PromiseLike<readonly HistoryAdmission[]>): Promise<GetSessionHistoryResponse> {
  const [tip, laneValue, usageRows] = await readHistoryHead(storage, context);
  const entries = tip?.value ? await storage.scanBranch({ start: tip.value, order: "oldestFirst" }, context) : [];
  const operations = await historyOperations(storage, entries, context);
  const state = laneValue?.value;
  const [{ admittedIds, reasons }, run] = await Promise.all([readAdmissionMeta(readAdmissions), historyRun(storage, operations, state, context)]);
  return historyPageOf({ entries, operations, state, page, admittedIds, reasons, run, usageRows });
}

/** A selection record written against an older shape may no longer parse:
 * browsing degrades the verdict to `null` — read-only — rather than failing
 * the whole transcript read. Every other projection failure still throws:
 * an unknown verdict is safe only when the record itself cannot be read. */
function pendingClarificationOf(entries: readonly Entry[]): number | null {
  try { return projectPilgrimage(entries).clarification?.id ?? null; }
  catch (error) {
    if (error instanceof ZodError) return null;
    throw error;
  }
}

function historyPageOf(input: HistoryPageInput): GetSessionHistoryResponse {
  const { entries, operations, state, page, admittedIds, reasons, run, usageRows } = input;
  const { byEntry, unfinished } = operations;
  const toolResults = historyToolResults(entries, byEntry, scrub);
  const calls = historyCallsFromRows(usageRows, entries, byEntry, scrub);
  const runWithReason = run && withAdmissionReason(run, reasons);
  const runs = historyRuns(operations, state, admittedIds).map((item) => withAdmissionReason(item, reasons));
  const pendingClarificationId = pendingClarificationOf(entries);
  return { ...transcriptPage(entries, byEntry, unfinished, page), pending_clarification_id: pendingClarificationId, run: runWithReason, tool_results: toolResults, calls, runs };
}

function transcriptPage(entries: readonly Entry[], byEntry: ReadonlyMap<string, string>, unfinished: ReadonlySet<string>, page: HistoryPage) {
  const items = historyItems(entries, byEntry);
  const retried = retriedRuns(items, unfinished);
  const shows = (entry: Entry) => !retried.has(byEntry.get(entry.id) ?? "");
  const shown = entries.filter(shows);
  const all = items.filter(({ entry }) => shows(entry));
  const next = page.offset + page.limit;
  return { messages: all.slice(page.offset, next).map((item) => item.message), revision: entries.at(-1)?.seq ?? 0,
    next_offset: all.length > next && next <= 1000 ? next : null, steps: historySteps(shown, pageEntries(shown, all, page)) };
}

/** The rows these entries show, each tagged with the run that wrote it. */
function historyItem(entry: Entry, answers: ReturnType<typeof historyAnswers>, byEntry: ReadonlyMap<string, string>): HistoryItem | null {
  const answer = answers.get(entry);
  if (answer) return { entry, message: answer };
  const message = proseMessage(entry);
  if (!message) return null;
  const operationId = byEntry.get(entry.id);
  return { entry, message: operationId ? { ...message, operation_id: operationId } : message };
}

function historyItems(entries: readonly Entry[], byEntry: ReadonlyMap<string, string>): HistoryItem[] {
  const answers = historyAnswers(entries, byEntry, scrub);
  return entries.flatMap((entry) => {
    const item = historyItem(entry, answers, byEntry);
    return item ? [item] : [];
  });
}

/** Every entry is on one page, shown or not: a page runs from its first row to the next page's, so the steps of a call
 * that said nothing are read with the rows around it. */
function pageEntries(entries: readonly Entry[], rows: readonly HistoryItem[], { offset, limit }: HistoryPage): readonly Entry[] {
  const positionOf = (row: HistoryItem | undefined) => row ? entries.indexOf(row.entry) : entries.length;
  return entries.slice(positionOf(rows[offset]), positionOf(rows[offset + limit]));
}

async function historyRun(storage: Storage | Session, operations: HistoryOperations, state: LaneState | undefined, context: Context): Promise<SessionRunStatus | null> {
  const id = state?.currentOperationId ?? state?.lastOperationId;
  if (!id) return null;
  const known = operations.results.find((item) => item.operationId === id);
  const result = known ?? (await storage.getValue(operationResult(id), context))?.value;
  return runStatusOf(id, result);
}

interface HistoryItem { entry: Entry; message: SessionHistoryMessage }
/** "Try again" asks a question that ended unfinished once more, in the same words; only the newest asking shows. An
 * unfinished asking's run is left out whole, what it said and the calls it made, when nothing outside that run comes
 * before the next question. A question answered, still running, or followed by another question stays. */
function retriedRuns(items: readonly HistoryItem[], unfinished: ReadonlySet<string>): ReadonlySet<string> {
  return new Set(items.flatMap((item, index) => isRetried(item, items.slice(index + 1), unfinished) ? [item.message.operation_id ?? ""] : []));
}
function originalUserText(item: HistoryItem): string {
  return item.entry.type === "message" ? messageText(item.entry.message) : item.message.content;
}

interface UserTexts { readonly raw: string; readonly scrubbed: string }

function userTexts(item: HistoryItem): UserTexts {
  const raw = originalUserText(item);
  return { raw, scrubbed: scrub.text(raw) };
}

function asksSameQuestion(failed: UserTexts, next: UserTexts): boolean {
  return next.raw === failed.raw || next.raw === failed.scrubbed;
}

function isRetried(item: HistoryItem, after: readonly HistoryItem[], unfinished: ReadonlySet<string>): boolean {
  const { message } = item;
  if (message.role !== "user" || message.operation_id === undefined || !unfinished.has(message.operation_id)) return false;
  const next = after.findIndex((candidate) => candidate.message.role === "user");
  const nextItem = after[next];
  if (!nextItem || !asksSameQuestion(userTexts(item), userTexts(nextItem))) return false;
  return after.slice(0, next).every((candidate) => candidate.message.operation_id === message.operation_id);
}

/** What a person or the assistant said. The calls an assistant made are its own working. */
function proseMessage(entry: Entry): SessionHistoryMessage | undefined {
  if (entry.type !== "message") return undefined;
  const { message, timestamp } = entry;
  if (message.role !== "user" && message.role !== "assistant") return undefined;
  const content = scrub.text(messageText(message));
  return content ? { role: message.role, content, created_at: new Date(timestamp).toISOString(), response_data: null } : undefined;
}
