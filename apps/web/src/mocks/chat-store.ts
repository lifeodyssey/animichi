import { GetSessionHistoryResponse } from "@animichi/contract";
import type { ChatEnvelopeWire } from "./wire";
import { readMockSessionValue, writeMockSessionValue } from "../lib/dev-mock-session-storage";

export const MOCK_CHAT_STORE_KEY = "animichi.mock-chat.v1";

export interface StoredChatMessage {
  readonly role: string;
  readonly operation_id?: string;
  readonly content: string;
  readonly response_data?: Record<string, unknown>;
  readonly created_at: string;
}

export interface StoredChatSession {
  readonly session_id: string;
  readonly title: string;
  readonly first_query: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly messages: readonly StoredChatMessage[];
}

interface ChatStore {
  readonly sessions: Record<string, StoredChatSession>;
}

interface SaveTurnInput {
  readonly sessionId: string;
  readonly operationId: string;
  readonly query: string;
  readonly envelope: ChatEnvelopeWire;
  readonly seed: () => ChatStore;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasString(record: Record<string, unknown>, key: string): boolean {
  return typeof record[key] === "string";
}

function isMessage(value: unknown): value is StoredChatMessage {
  return isRecord(value) && hasString(value, "role") && hasString(value, "content") && hasString(value, "created_at");
}

function isSession(value: unknown): value is StoredChatSession {
  if (!isRecord(value)) return false;
  return hasString(value, "session_id") && hasString(value, "title") && hasString(value, "first_query")
    && hasString(value, "created_at") && hasString(value, "updated_at")
    && Array.isArray(value.messages) && value.messages.every(isMessage);
}

function readStoreValue(value: unknown): ChatStore | undefined {
  if (!isRecord(value) || !isRecord(value.sessions)) return undefined;
  return Object.values(value.sessions).every(isSession)
    ? { sessions: value.sessions as Record<string, StoredChatSession> }
    : undefined;
}

function parseStore(raw: string | null): ChatStore | undefined {
  if (raw === null) return undefined;
  try {
    return readStoreValue(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

function writeStore(store: ChatStore): void {
  writeMockSessionValue(MOCK_CHAT_STORE_KEY, JSON.stringify(store));
}

export function loadMockChatStore(seed: () => ChatStore): ChatStore {
  const existing = parseStore(readMockSessionValue(MOCK_CHAT_STORE_KEY));
  if (existing !== undefined) return existing;
  const initial = seed();
  writeStore(initial);
  return initial;
}

function defaultTitle(input: SaveTurnInput, query: string): string {
  const generated = input.envelope.generated_title;
  return query !== "" ? generated || query : generated;
}

function sessionTitle(existing: StoredChatSession | undefined, input: SaveTurnInput, query: string): string {
  return existing?.title ?? defaultTitle(input, query);
}

function sessionFirstQuery(existing: StoredChatSession | undefined, input: SaveTurnInput, query: string): string {
  return existing?.first_query ?? (query !== "" ? query : input.envelope.generated_title);
}

function userTurn(input: SaveTurnInput, query: string, now: string): StoredChatMessage[] {
  return query === "" ? [] : [{ role: "user", operation_id: input.operationId, content: query, created_at: now }];
}

function assistantTurn(input: SaveTurnInput, now: string): StoredChatMessage {
  return {
    role: "assistant", operation_id: input.operationId, content: input.envelope.message,
    response_data: input.envelope as unknown as Record<string, unknown>, created_at: now,
  };
}

function nextMessages(existing: StoredChatSession | undefined, input: SaveTurnInput, query: string, now: string): StoredChatMessage[] {
  return [...(existing?.messages ?? []), ...userTurn(input, query, now), assistantTurn(input, now)];
}

function nextSession(existing: StoredChatSession | undefined, input: SaveTurnInput, query: string, now: string): StoredChatSession {
  return {
    session_id: input.sessionId,
    title: sessionTitle(existing, input, query),
    first_query: sessionFirstQuery(existing, input, query),
    created_at: existing?.created_at ?? now,
    updated_at: now,
    messages: nextMessages(existing, input, query, now),
  };
}

export function saveMockChatTurn(input: SaveTurnInput): void {
  const store = loadMockChatStore(input.seed);
  const existing = store.sessions[input.sessionId];
  if (existing?.messages.some((message) => message.operation_id === input.operationId)) return;
  const now = new Date().toISOString();
  store.sessions[input.sessionId] = nextSession(existing, input, input.query.trim(), now);
  writeStore(store);
}

export function mockChatMessages(sessionId: string, seed: () => ChatStore): readonly StoredChatMessage[] {
  return loadMockChatStore(seed).sessions[sessionId]?.messages ?? [];
}

export function mockChatSessions(seed: () => ChatStore): readonly StoredChatSession[] {
  const store = loadMockChatStore(seed);
  return Object.values(store.sessions).sort((left, right) => right.updated_at.localeCompare(left.updated_at));
}

export function validHistory(messages: readonly StoredChatMessage[]): GetSessionHistoryResponse["messages"] {
  return GetSessionHistoryResponse.parse({
    revision: 1, next_offset: null, run: null, messages,
  }).messages;
}
