import { HIDDEN_TOOL_STEPS } from "./i18n";
import type { ChatUIMessage } from "./use-chat-session";
import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { GetSessionHistoryResponse } from "@animichi/contract";
import type { ChatDataPart } from "@animichi/contract";
import { authHeaders } from "../../lib/auth/auth-session";
import { conversationMessagesUrl } from "./config";
import { parseChatDataPart } from "./data-parts";

export interface HistoryEntry {
  readonly id?: string;
  readonly role: string;
  readonly content: string;
  readonly intent?: string;
  readonly operationId?: string;
  /** The scrubbed structured answer the turn recorded, contract-validated at
   * this boundary; absent for prose rows and payloads that fail validation. */
  readonly responseData?: ChatDataPart;
}

export interface HistoryPage {
  readonly entries: readonly HistoryEntry[];
  readonly revision: number;
}

export type ConversationHistoryStatus = "idle" | "loading" | "error" | "success";

export interface ConversationHistory {
  readonly status: ConversationHistoryStatus;
  readonly entries: readonly HistoryEntry[];
  readonly revision: number;
  readonly retry: () => void;
}

function toEntry(row: { readonly role: string; readonly content: string; readonly operation_id?: string; readonly response_data?: unknown }): HistoryEntry {
  const responseData = row.response_data === null || row.response_data === undefined ? undefined : parseChatDataPart(row.response_data) ?? undefined;
  return { role: row.role, content: row.content, intent: responseData?.intent ?? responseIntent(row), operationId: row.operation_id, responseData };
}

function responseIntent(row: { readonly response_data?: unknown }): string | undefined {
  if (typeof row.response_data !== "object" || row.response_data === null || !("intent" in row.response_data)) return undefined;
  const { intent } = row.response_data;
  return typeof intent === "string" ? intent : undefined;
}

/** The native snapshot supplies this operation's assistant state; retain its prompt and all other history. */
export function withoutSnapshotAssistant(history: ConversationHistory, operationId: string | undefined): ConversationHistory {
  if (!operationId) return history;
  return { ...history, entries: history.entries.filter((entry) => entry.role !== "assistant" || entry.operationId !== operationId) };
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

async function fetchHistoryPage(baseUrl: string, sessionId: string, offset: number, headers: HeadersInit) {
  const response = await fetch(`${conversationMessagesUrl(baseUrl, sessionId)}?offset=${String(offset)}&limit=100`, { headers });
  if (!response.ok) throw new Error(`messages responded ${String(response.status)}`);
  const payload: unknown = await response.json();
  return GetSessionHistoryResponse.parse(payload);
}

/** Every page is read: the oldest-first transcript means stopping at the
 * first page drops the NEWEST messages of a long conversation. */
async function historyEntries(baseUrl: string, sessionId: string, headers: HeadersInit, offset: number): Promise<{ entries: HistoryEntry[]; revision: number }> {
  const page = await fetchHistoryPage(baseUrl, sessionId, offset, headers);
  if (page.next_offset === null) return { entries: page.messages.map(toEntry), revision: page.revision };
  const rest = await historyEntries(baseUrl, sessionId, headers, page.next_offset);
  return { entries: [...page.messages.map(toEntry), ...rest.entries], revision: rest.revision };
}

/** Anonymous when signed out (existing behaviour); adds a Bearer token once signed in.
 * Native history restores committed prompts and preceding operations; current
 * assistant state comes from the separate SDK snapshot/live stream. */
export async function fetchHistory(baseUrl: string, sessionId: string): Promise<HistoryPage> {
  return historyEntries(baseUrl, sessionId, await authHeaders(), 0);
}

function historyQueryOptions(baseUrl: string, sessionId?: string) {
  return {
    queryKey: ["chat", "history", baseUrl, sessionId],
    queryFn: () => fetchHistory(baseUrl, sessionId ?? ""),
    enabled: sessionId !== undefined,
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
  query: { data: HistoryPage | undefined; isSuccess: boolean; isError: boolean },
  sessionId: string | undefined,
): Omit<ConversationHistory, "retry"> {
  return {
    status: toStatus(query, sessionId !== undefined),
    entries: query.data?.entries ?? [],
    revision: query.data?.revision ?? 0,
  };
}

/**
 * A3: restore a historical session via `GET /v1/conversations/{id}/messages`.
 * Failures are surfaced as an explicit error status — never as an empty,
 * writable-looking session.
 */
export function useConversationHistory(baseUrl: string, sessionId?: string): ConversationHistory {
  const query = useQuery(historyQueryOptions(baseUrl, sessionId));
  const { refetch } = query;
  const retry = useCallback(() => void refetch(), [refetch]);
  return { ...toConversationHistory(query, sessionId), retry };
}

/** Identity headers are not a replacement: keep history until the SDK has visible assistant content. */
export function snapshotOperationId(messages: readonly ChatUIMessage[], operationId: string | undefined): string | undefined {
  const snapshot = messages.find((message) => message.role === "assistant" && message.id === operationId);
  return snapshot?.parts.some(displayedSnapshotPart) ? operationId : undefined;
}

function displayedSnapshotPart(part: ChatUIMessage["parts"][number]): boolean {
  if (part.type === "text") return part.text.length > 0;
  if (part.type === "data-response") return true;
  return part.type.startsWith("tool-") && !HIDDEN_TOOL_STEPS.has(part.type.slice(5));
}
