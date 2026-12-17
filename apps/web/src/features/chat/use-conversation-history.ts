import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import type { UseQueryOptions } from "@tanstack/react-query";
import { useCallback } from "react";
import { GetSessionHistoryResponse } from "@animichi/contract";
import type { ChatDataPart, SessionRunStatus } from "@animichi/contract";
import { authHeaders } from "../../lib/auth/auth-session";
import { conversationMessagesUrl } from "./config";
import { parseChatDataPart } from "./data-parts";
import { clarifyIdOf } from "./lib/clarification-ids";

export interface HistoryEntry {
  readonly id?: string;
  readonly role: string;
  readonly content: string;
  readonly intent?: string;
  readonly operationId?: string;
  /** A deterministic commitment's entry identity — the same id its settled
   * stream opens with — so the transcript row and the stream card merge into
   * one. Present only on rows the commitment itself recorded. */
  readonly entryId?: string;
  /** The scrubbed structured answer the turn recorded, contract-validated at
   * this boundary; absent for prose rows and payloads that fail validation. */
  readonly responseData?: ChatDataPart;
}

export interface HistoryPage {
  readonly entries: readonly HistoryEntry[];
  readonly revision: number;
  /** The lane's latest run as of this snapshot: a restore whose read caught
   * an operation still in flight carries `running`, which is the ONLY warrant
   * for re-reading the verdict once that stream settles. */
  readonly run: SessionRunStatus | null;
  /** The server's own verdict on which clarification is still open (`null`
   * when none is): the ONLY authority a clarify card's interactivity may
   * follow. Reads served before the field existed omit it, and an absent
   * verdict means the settled rows cannot be trusted either way. */
  readonly pendingClarificationId: number | null;
}

export type ConversationHistoryStatus = "idle" | "loading" | "error" | "success";

export interface ConversationHistory {
  readonly status: ConversationHistoryStatus;
  readonly entries: readonly HistoryEntry[];
  readonly revision: number;
  readonly pendingClarificationId: number | null;
  readonly run: SessionRunStatus | null;
  /** A server read is in flight beyond the first load: its resolution
   * already answers any verdict question a stream-end warrant could ask. */
  readonly isRefetching: boolean;
  readonly retry: () => void;
}

/** Rows before the widened projection carry intent metadata only: no message
 * and no data. They stay plain text rows, never partial cards. */
function isIntentMetadata(part: ChatDataPart): boolean {
  return part.message === undefined && part.data === undefined;
}

function toEntry(row: { readonly role: string; readonly content: string; readonly operation_id?: string; readonly entry_id?: string; readonly response_data?: unknown }): HistoryEntry {
  const parsed = row.response_data === null || row.response_data === undefined ? undefined : parseChatDataPart(row.response_data) ?? undefined;
  const responseData = parsed !== undefined && isIntentMetadata(parsed) ? undefined : parsed;
  return { role: row.role, content: row.content, intent: parsed?.intent ?? responseIntent(row), operationId: row.operation_id, entryId: row.entry_id, responseData };
}

function responseIntent(row: { readonly response_data?: unknown }): string | undefined {
  if (typeof row.response_data !== "object" || row.response_data === null || !("intent" in row.response_data)) return undefined;
  const { intent } = row.response_data;
  return typeof intent === "string" ? intent : undefined;
}

/** A question asked again shows once: its first asking, and whatever came of it, give way to the new one. */
export function withoutOperation(history: ConversationHistory, operationId: string | undefined): ConversationHistory {
  if (!operationId) return history;
  return { ...history, entries: history.entries.filter((entry) => entry.operationId !== operationId) };
}

/** The question the conversation saved for this operation. */
export function savedQuestion(history: ConversationHistory, operationId: string | undefined): string | undefined {
  if (!operationId) return undefined;
  return history.entries.filter((entry) => entry.role === "user" && entry.operationId === operationId).at(-1)?.content;
}

function parseHistoryPage(payload: unknown) {
  try {
    return GetSessionHistoryResponse.parse(payload);
  }
  catch {
    throw new HistoryContractError();
  }
}

async function fetchHistoryPage(baseUrl: string, sessionId: string, offset: number, headers: HeadersInit, signal?: AbortSignal) {
  const response = await fetch(`${conversationMessagesUrl(baseUrl, sessionId)}?offset=${String(offset)}&limit=100`, { headers, signal });
  if (!response.ok) throw new HistoryHttpError(response.status);
  /* Only malformed JSON is the contract defect: a connection cut AFTER the
   * headers but mid-body rejects `json()` with a transport error (TypeError
   * in browsers), and that transient failure must keep its bounded retry. */
  const payload: unknown = await response.json().catch((error: unknown) => {
    if (error instanceof SyntaxError) throw new HistoryContractError();
    throw error;
  });
  return parseHistoryPage(payload);
}

/** The transcript is server-capped (offset ≤ 1000 at 100 a page); anything beyond is a defect, not a transcript. */
const PAGE_CAP = 12;
const REVISION_RETRIES = 2;

/** A deterministic pagination defect: repeating the same read yields the same
 * failure, so React Query's outer retries must not multiply it. Transient
 * transport failures stay retryable — they never carry this base. */
export class HistoryDeterministicError extends Error {}

export class HistoryRevisionError extends HistoryDeterministicError {
  constructor() { super("The conversation changed while its pages were read"); this.name = "HistoryRevisionError"; }
}

export class HistoryCursorError extends HistoryDeterministicError {
  constructor(next: number, offset: number) { super(`messages cursor did not advance: ${String(next)} after ${String(offset)}`); this.name = "HistoryCursorError"; }
}

/** An answered HTTP error is deterministic: the same read reproduces it, so
 * the outer retry must not multiply it either. Only an unanswered fetch — a
 * genuine network failure — is transient enough to retry. */
export class HistoryHttpError extends HistoryDeterministicError {
  constructor(status: number) { super(`messages responded ${String(status)}`); this.name = "HistoryHttpError"; }
}

/** A body that is not the contract's shape — malformed JSON or a schema
 * violation — is deterministic too: the server sends the same bytes again. */
export class HistoryContractError extends HistoryDeterministicError {
  constructor() { super("messages answered outside the contract"); this.name = "HistoryContractError"; }
}

interface HistoryPageRead {
  readonly entries: HistoryEntry[];
  readonly pendingClarificationId: number | null;
  readonly run: SessionRunStatus | null;
  readonly revision: number;
  readonly consistent: boolean;
}

function cursorOf(next: number | null, offset: number): number | null {
  if (next === null) return null;
  if (next <= offset) throw new HistoryCursorError(next, offset);
  return next;
}

async function historyEntries(baseUrl: string, sessionId: string, headers: HeadersInit, offset: number, signal?: AbortSignal, depth = 0): Promise<HistoryPageRead> {
  if (depth >= PAGE_CAP) throw new HistoryDeterministicError("messages exceeded the page cap");
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const page = await fetchHistoryPage(baseUrl, sessionId, offset, headers, signal);
  const mine = page.messages.map(toEntry);
  const next = cursorOf(page.next_offset, offset);
  if (next === null) return { entries: mine, pendingClarificationId: page.pending_clarification_id ?? null, run: page.run ?? null, revision: page.revision, consistent: true };
  const rest = await historyEntries(baseUrl, sessionId, headers, next, signal, depth + 1);
  return { entries: [...mine, ...rest.entries], pendingClarificationId: rest.pendingClarificationId, run: rest.run, revision: rest.revision, consistent: rest.consistent && rest.revision === page.revision };
}

/** One restore reads ONE revision: a retry folding in another tab shifts page
 * boundaries mid-read, so a moved revision restarts the read from the first
 * page. A revision that never settles is an error, never a cross-revision splice. */
async function consistentHistory(baseUrl: string, sessionId: string, headers: HeadersInit, signal?: AbortSignal, attempt = 0): Promise<HistoryPage> {
  const read = await historyEntries(baseUrl, sessionId, headers, 0, signal);
  if (read.consistent) return { entries: read.entries, pendingClarificationId: read.pendingClarificationId, run: read.run, revision: read.revision };
  if (attempt >= REVISION_RETRIES) throw new HistoryRevisionError();
  return consistentHistory(baseUrl, sessionId, headers, signal, attempt + 1);
}

/** The query-facing read: stamps the publish generation BEFORE the first
 * byte goes out and applies the staleness judgment to whatever comes back. */
async function guardedHistory(client: QueryClient, baseUrl: string, sessionId: string, signal?: AbortSignal): Promise<HistoryPage> {
  const startedAtSeq = ledgerOf(client, baseUrl, sessionId).seq;
  const result = await consistentHistory(baseUrl, sessionId, await authHeaders(), signal);
  return guardVerdict(client, baseUrl, sessionId, startedAtSeq, result);
}

/** Anonymous when signed out (existing behaviour); adds a Bearer token once signed in.
 * Native history restores committed prompts and preceding operations; current
 * assistant state comes from the separate SDK snapshot/live stream. */
export async function fetchHistory(baseUrl: string, sessionId: string, signal?: AbortSignal): Promise<HistoryPage> {
  return consistentHistory(baseUrl, sessionId, await authHeaders(), signal);
}

/** The browser's own retry budget for transient failures: React Query's
 * default is three retries, and a custom strategy REPLACES that default, so
 * the transient path names the same ceiling explicitly instead of inheriting
 * none. */
export const HISTORY_TRANSIENT_RETRIES = 3;

/** Transient failures keep the query client's outer retry — bounded, so a
 * lasting outage converges to the manual-retry error state instead of pinning
 * the conversation locked in a loading that never ends. Deterministic
 * pagination defects fail once: repeating the same read reproduces them, and
 * multiplying them spends the drift budget the re-reads already spent. */
function retryTransient(failureCount: number, error: Error): boolean {
  if (error instanceof HistoryDeterministicError) return false;
  return failureCount < HISTORY_TRANSIENT_RETRIES;
}

function historyQueryOptions(client: QueryClient, baseUrl: string, sessionId: string | undefined): UseQueryOptions<HistoryPage, Error, HistoryPage, (string | undefined)[]> {
  return {
    queryKey: ["chat", "history", baseUrl, sessionId],
    /* A sessionless page never reads history at all: `skipToken` is no
     * queryFn at all, so the cache cannot even poison itself with a missing
     * fetcher — and it IS the disabling, so no separate `enabled` exists
     * to disagree with it. */
    queryFn: sessionId === undefined ? skipToken : ({ signal }: { signal: AbortSignal }) => guardedHistory(client, baseUrl, sessionId, signal),
    retry: retryTransient,
  };
}

function toStatus(
  query: { isSuccess: boolean; isError: boolean },
  enabled: boolean,
): ConversationHistoryStatus {
  if (!enabled) return "idle";
  if (query.isError) return "error";
  return query.isSuccess ? "success" : "loading";
}

function toConversationHistory(
  query: { data: HistoryPage | undefined; isSuccess: boolean; isError: boolean; isRefetching: boolean },
  sessionId: string | undefined,
): Omit<ConversationHistory, "retry"> {
  const entries = query.data?.entries ?? [];
  const revision = query.data?.revision ?? 0;
  const pendingClarificationId = query.data?.pendingClarificationId ?? null;
  const run = query.data?.run ?? null;
  return { status: toStatus(query, sessionId !== undefined), entries, revision, pendingClarificationId, run, isRefetching: query.isRefetching };
}

/**
 * The page's own newest clarification, published ahead of any refetch: a
 * post whose stream offers a new clarify card IS the server's newest verdict
 * by construction (the projection can never reopen what it replaced), so the
 * history cache carries it immediately. The write itself never refetches —
 * the page already knows the truth — but the query is invalidated WITHOUT
 * refetching, so a remount over the same production client re-verifies
 * against the server instead of inheriting the thirty-second staleness of a
 * snapshot that predates the post. A plain completed replay publishes
 * nothing: only the page's own post can outrun the snapshot it rode. */
/**
 * The generation ledger of every clarification a page on this client has
 * published, partitioned exactly like the cache itself: WeakMap-keyed by the
 * QueryClient so a fresh client starts clean and the entries die with it, and
 * per (baseUrl, sessionId) inside so neither leaks across sessions. `seq` is
 * the monotonic generation of publishes: a `/messages` request that STARTED
 * before the newest publish can never carry its answer, because the server
 * only commits a clarification after the operation ends — so when such a
 * response arrives, the published verdict is preserved instead of letting the
 * stale read rewind the cache, and the query is re-invalidated without
 * refetching so the next mount re-verifies rather than inheriting the rewind.
 */
interface PublishLedger {
  seq: number;
  /** Only the NEWEST publish matters: every older one is either closed or
   * superseded by it, and a superseded id can never be the verdict a late
   * response should preserve. Absent once the newest generation closes. */
  latest?: { readonly operationId: string; readonly clarificationId: number };
}

const ledgersByClient = new WeakMap<QueryClient, Map<string, PublishLedger>>();

function ledgersOf(client: QueryClient): Map<string, PublishLedger> {
  const existing = ledgersByClient.get(client);
  if (existing) return existing;
  const ledgers = new Map<string, PublishLedger>();
  ledgersByClient.set(client, ledgers);
  return ledgers;
}

function ledgerOf(client: QueryClient, baseUrl: string, sessionId: string): PublishLedger {
  const key = `${baseUrl}:${sessionId}`;
  const existing = ledgersOf(client).get(key);
  if (existing) return existing;
  const ledger: PublishLedger = { seq: 0 };
  ledgersOf(client).set(key, ledger);
  return ledger;
}

export function publishPendingClarification(client: QueryClient, baseUrl: string, sessionId: string, clarificationId: number, operationId: string): void {
  const ledger = ledgerOf(client, baseUrl, sessionId);
  ledger.seq += 1;
  ledger.latest = { operationId, clarificationId };
  const queryKey = ["chat", "history", baseUrl, sessionId];
  client.setQueryData<HistoryPage>(queryKey, (page) =>
    page === undefined ? undefined : { ...page, pendingClarificationId: clarificationId });
  void client.invalidateQueries({ queryKey, refetchType: "none" });
}

/** A successful pick clears the generation its id published: the verdict it
 * wrote is closed history now, and nothing about it should survive into the
 * staleness judgment of a late response. The generation counter still moves,
 * so a request already in flight keeps no claim it never earned. */
export function resolvePublishedClarification(client: QueryClient, baseUrl: string, sessionId: string, clarificationId: number): void {
  const ledger = ledgerOf(client, baseUrl, sessionId);
  ledger.seq += 1;
  if (ledger.latest?.clarificationId === clarificationId) ledger.latest = undefined;
}

/** The response's own coverage of a publish: either the transcript already
 * records the operation's committed STRUCTURED answer carrying this very
 * clarification, or the server's verdict names the id the publish coined.
 * The operation's opening prose rides the same operation id with
 * `response_data: null` while the model is still working — bytes written
 * BEFORE the answer committed can never prove they postdate the verdict. */
function responseCovers(result: HistoryPage, record: { readonly operationId: string; readonly clarificationId: number }): boolean {
  if (result.pendingClarificationId === record.clarificationId) return true;
  return result.entries.some(
    (entry) => entry.role === "assistant" && entry.operationId === record.operationId
      && entry.responseData !== undefined && clarifyIdOf(entry.responseData) === record.clarificationId,
  );
}

/** The staleness judgment at the moment a response lands: a request that
 * started BEFORE the newest publish and does not cover it is a rewind — the
 * published verdict survives in its place and the query stays stale so the
 * next mount re-verifies. A request that started after the publish — or a
 * response that already covers it — is authoritative and clears the record. */
/** The response is authoritative — the server itself already speaks for the
 * publish: either the request went out after it (the publish was committed
 * before the first byte left), or the returned transcript covers the
 * operation despite the earlier start (a transient retry re-reading after
 * the commit). The generation it covered is closed. */
function closesGeneration(ledger: PublishLedger, startedAtSeq: number, result: HistoryPage, record: { readonly operationId: string; readonly clarificationId: number }): boolean {
  if (startedAtSeq !== ledger.seq && !responseCovers(result, record)) return false;
  ledger.latest = undefined;
  return true;
}

function guardVerdict(client: QueryClient, baseUrl: string, sessionId: string, startedAtSeq: number, result: HistoryPage): HistoryPage {
  const ledger = ledgerOf(client, baseUrl, sessionId);
  const record = ledger.latest;
  if (record === undefined || closesGeneration(ledger, startedAtSeq, result, record)) return result;
  /* The rewind: the request predates the publish, so its bytes cannot know
   * the newer verdict — preserve the published id in place of the stale one
   * and re-mark the query stale without refetching, so the CURRENT page
   * keeps the truth at zero extra reads while the next mount re-verifies. */
  scheduleReinvalidate(client, baseUrl, sessionId, ledger.seq);
  return { ...result, pendingClarificationId: record.clarificationId };
}

/** A macrotask, deliberately: the success dispatch that would reset
 * `isInvalidated` back to false rides the microtask chain this very
 * resolution feeds, so only a task queued AFTER every microtask lands
 * behind it — queueMicrotask would interleave mid-chain. The callback
 * re-checks the generation it was scheduled for is STILL the open one: a
 * generation that closed in the meantime — resolved by the visitor's own
 * pick or confirmed by an authoritative read — has nothing left to
 * re-verify, and re-marking would only age the fresh cache pointlessly. */
function scheduleReinvalidate(client: QueryClient, baseUrl: string, sessionId: string, scheduledSeq: number): void {
  setTimeout(() => {
    const ledger = ledgerOf(client, baseUrl, sessionId);
    if (ledger.seq !== scheduledSeq || ledger.latest === undefined) return;
    void client.invalidateQueries({ queryKey: ["chat", "history", baseUrl, sessionId], refetchType: "none" });
  }, 0);
}

/**
 * A3: restore a historical session via `GET /v1/conversations/{id}/messages`.
 * Failures are surfaced as an explicit error status — never as an empty,
 * writable-looking session.
 */
export function useConversationHistory(baseUrl: string, sessionId?: string): ConversationHistory {
  const client = useQueryClient();
  const query = useQuery(historyQueryOptions(client, baseUrl, sessionId));
  const { refetch } = query;
  const retry = useCallback(() => {
    if (sessionId === undefined) return;
    void refetch();
  }, [refetch, sessionId]);
  return { ...toConversationHistory(query, sessionId), retry };
}
