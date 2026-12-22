/**
 * The conversation-history accumulation lane: the bounded `next_offset`
 * pagination loop, the transcript reduction over the ACCUMULATED rows, and
 * the pending-clarification projection — pure over one fetch-a-page seam so
 * the whole grammar is provable without a network. The edge reads pages
 * oldest-first at 100 rows a page and answers `next_offset` while more rows
 * exist; a single-page read of a long conversation silently drops the
 * recent tail, so the loop is the only honest read.
 */

import { z } from "zod";
import { GetSessionHistoryResponse } from "@animichi/contract/session-history-contract";
import type { ConversationHistorySnapshot, ConversationTranscriptEntry, PendingClarificationView } from "../ports";
import { searchResultPointsOf } from "./search-result-points";

/** The transcript is server-capped (offset ≤ 1000 at 100 a page); anything
 * beyond that is a pagination defect, never a longer transcript. */
export const MAX_HISTORY_PAGES = 12;

/* One page as the native-history door answers it, minus the fields the
 * loop never reads. */
type HistoryPagePayload = z.infer<typeof GetSessionHistoryResponse>;
type HistoryRow = HistoryPagePayload["messages"][number];

/** Fetch one page at `offset` — the seam the gateway binds its auth headers onto. */
export type HistoryPageFetch = (offset: number, signal: AbortSignal | undefined) => Promise<unknown>;

export class HistoryCursorStalledError extends Error {
  constructor() {
    super("messages cursor did not advance");
    this.name = "HistoryCursorStalledError";
  }
}

function entryText(row: HistoryRow): string {
  if (row.role === "assistant") return row.response_data?.message ?? row.content;
  return row.content;
}

/* The transcript reduced to renderable bubbles: user and assistant rows
 * only, in order, with empty rows dropped — tool rows, system rows and
 * selection commitments are not conversation bubbles. Ids derive from the
 * CUMULATIVE row position, so a row on page two can never collide with a
 * row on page one. */
function transcriptEntries(rows: readonly HistoryRow[]): ConversationTranscriptEntry[] {
  const entries: ConversationTranscriptEntry[] = [];
  rows.forEach((row, index) => {
    if (row.role !== "user" && row.role !== "assistant") return;
    const text = entryText(row);
    if (text.trim() !== "") entries.push({ id: `history-${String(index)}`, role: row.role, text });
  });
  return entries;
}

function clarifyChoiceOf(candidate: unknown): { id: string; label: string } | undefined {
  if (typeof candidate !== "object" || candidate === null) return undefined;
  const record = candidate as Record<string, unknown>;
  const id = record.id ?? record.bangumi_id;
  const label = record.title ?? record.name;
  if ((typeof id !== "string" && typeof id !== "number") || typeof label !== "string" || label === "") return undefined;
  return { id: String(id), label };
}

function clarifyChoicesOf(candidates: readonly unknown[]): { id: string; label: string }[] {
  return candidates.slice(0, 6).flatMap((candidate) => {
    const choice = clarifyChoiceOf(candidate);
    return choice === undefined ? [] : [choice];
  });
}

function clarificationDataOf(row: HistoryRow | undefined): { readonly clarification_id?: number; readonly candidates?: readonly unknown[] } | undefined {
  return row?.response_data?.data as { readonly clarification_id?: number; readonly candidates?: readonly unknown[] } | undefined;
}

function matchingClarifyRow(rows: readonly HistoryRow[], pendingId: number): HistoryRow | undefined {
  return [...rows].reverse().find((row) =>
    row.role === "assistant" && row.response_data?.intent === "clarify" && clarificationDataOf(row)?.clarification_id === pendingId);
}

/* The server's `pending_clarification_id` is the ONLY authority: when it is
 * null or absent, NO row — however fresh — makes chips clickable. When it
 * names a revision, exactly the matching clarify row re-arms. */
function viewOfRow(row: HistoryRow | undefined, pendingId: number): PendingClarificationView | undefined {
  if (row === undefined) return undefined;
  const choices = clarifyChoicesOf(clarificationDataOf(row)?.candidates ?? []);
  const question = row.response_data?.message ?? row.content;
  if (choices.length < 2 || question === "") return undefined;
  return { question, clarificationId: pendingId, choices };
}

function pendingClarificationOf(rows: readonly HistoryRow[], pendingId: number | null | undefined): PendingClarificationView | undefined {
  if (pendingId === null || pendingId === undefined) return undefined;
  return viewOfRow(matchingClarifyRow(rows, pendingId), pendingId);
}

function activeRunOf(page: HistoryPagePayload): { readonly activeRunId?: string } {
  return page.run?.status === "running" ? { activeRunId: page.run.run_id } : {};
}

/** Parse one page payload at the boundary — a malformed page is a contract
 * defect, not a transcript. */
export function parseHistoryPage(payload: unknown, label: string): HistoryPagePayload {
  const parsed = GetSessionHistoryResponse.safeParse(payload);
  if (!parsed.success) throw new Error(`Invalid response from ${label}`);
  return parsed.data;
}

/* One page step: parse, append, and either finish or follow the cursor. A
 * cursor that does not advance past the page just read is a deterministic
 * pagination defect — looping on it would hang the reload forever. */
function nextOffsetOf(page: HistoryPagePayload, offset: number): number | undefined {
  const next = page.next_offset;
  if (typeof next !== "number") return undefined;
  if (next <= offset) throw new HistoryCursorStalledError();
  return next;
}

interface AccumulatedHistory {
  readonly rows: readonly HistoryRow[];
  readonly page: HistoryPagePayload;
}

/* One recursion step is one page: parse, append, follow the cursor while it
 * advances and the page cap holds. The cap is a bound, not an error — a
 * transcript longer than the server ceiling reads its first twelve pages. */
async function readFrom(fetchPage: HistoryPageFetch, signal: AbortSignal | undefined, offset: number, depth: number, rows: readonly HistoryRow[]): Promise<AccumulatedHistory> {
  const page = parseHistoryPage(await fetchPage(offset, signal), "GET /v1/conversations/:id/messages");
  const all = [...rows, ...page.messages];
  const next = nextOffsetOf(page, offset);
  if (next === undefined || depth + 1 >= MAX_HISTORY_PAGES) return { rows: all, page };
  return readFrom(fetchPage, signal, next, depth + 1, all);
}

/* The LATEST search is the whole truth: scanning newest-first for the
 * last assistant row whose intent IS a search — never skipping an empty
 * one — because a search that found nothing is itself the answer the
 * visitor last saw. Falling back to an older search's spots would
 * resurrect rows the newer empty search already superseded. */
function isSearchRow(candidate: HistoryRow): boolean {
  const intent = candidate.response_data?.intent ?? "";
  return candidate.role === "assistant" && (intent === "search_nearby" || intent === "search_bangumi");
}

function restoredResultsOf(rows: readonly HistoryRow[]): ConversationHistorySnapshot["restoredSearchResults"] {
  const row = [...rows].reverse().find(isSearchRow);
  if (row === undefined) return undefined;
  const points = searchResultPointsOf(row.response_data?.intent ?? "", row.response_data?.data);
  return points.length === 0 ? undefined : points;
}

/** Read the whole transcript, following `next_offset` within the page cap,
 * and reduce the accumulated rows into the hydration snapshot: transcript
 * bubbles with stable cumulative ids, the latest page's run verdict, the
 * pending clarification scanned across EVERY page — a re-asked
 * clarification lives in the recent tail, never the first page — and the
 * completed search's selectable spots, restored through the exact same
 * validated projector the live stream used. */
export async function readAllHistoryPages(fetchPage: HistoryPageFetch, signal?: AbortSignal): Promise<ConversationHistorySnapshot> {
  const { rows, page } = await readFrom(fetchPage, signal, 0, 0, []);
  const restored = restoredResultsOf(rows);
  return { messages: transcriptEntries(rows), ...activeRunOf(page), ...pendingOf(rows, page), ...(restored === undefined ? {} : { restoredSearchResults: restored }) };
}

function pendingOf(rows: readonly HistoryRow[], page: HistoryPagePayload): { readonly pendingClarification?: PendingClarificationView } {
  const pending = pendingClarificationOf(rows, page.pending_clarification_id);
  return pending === undefined ? {} : { pendingClarification: pending };
}
