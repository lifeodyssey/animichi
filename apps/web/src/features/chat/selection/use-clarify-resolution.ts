import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { resolvePublishedClarification } from "../use-conversation-history";
import type { HistoryPage } from "../use-conversation-history";
import type { ChatUIMessage } from "../use-chat-session";
import type { ChatDataPart } from "@animichi/contract";
import type { ClarifyPickTurn } from "./use-clarify-pick";

/**
 * Session-shared record of clarifications THIS session resolved — but only on
 * the pick's own structured verdict: the selection stream's final envelope
 * carries `success` computed with exactly the semantics
 * `packages/agent/src/selection-outcome.ts` and the server projection share
 * (`status === "ok"`, plus `search_nearby / empty` as success), so an HTTP
 * 200 whose business result is an error never closes anything, and neither
 * does a refused or dropped pick — no `wasBusy` guess can. The registry
 * closes every card carrying the resolved id — across turns, across rows,
 * across remounts — because it is keyed by (QueryClient, session): a remount
 * over the same production cache finds the id closed even while the verdict
 * re-read it triggers still answers stale. The QueryClient write
 * `markResolved` also performs keeps the same cache entry the page reads the
 * verdict from closed in the meantime.
 */
export interface ClarifyResolution {
  readonly resolvedIds: ReadonlySet<number>;
  readonly markResolved: (clarificationId: number) => void;
}

interface ResolutionStore {
  readonly sessions: Map<string, ReadonlySet<number>>;
  readonly listeners: Set<() => void>;
  version: number;
}

/** The record lives exactly as long as the QueryClient does: keyed by the
 * client itself so a remount over the same production cache finds the id
 * closed even while the verdict re-read it triggers still answers stale,
 * while a new client — a fresh visit, a fresh test — starts clean. Sets are
 * immutable so the store's snapshot changes identity exactly when it changes. */
const storesByClient = new WeakMap<object, ResolutionStore>();

function storeOf(client: object): ResolutionStore {
  const existing = storesByClient.get(client);
  if (existing) return existing;
  const store: ResolutionStore = { sessions: new Map(), listeners: new Set(), version: 0 };
  storesByClient.set(client, store);
  return store;
}

function recordResolution(client: object, sessionId: string, clarificationId: number): void {
  const store = storeOf(client);
  const current = store.sessions.get(sessionId) ?? new Set<number>();
  if (current.has(clarificationId)) return;
  store.sessions.set(sessionId, new Set([...current, clarificationId]));
  store.version += 1;
  store.listeners.forEach((listener) => { listener(); });
}

const EMPTY_RESOLUTIONS: ReadonlySet<number> = new Set();

function resolutionsOf(client: object, sessionId: string | undefined): ReadonlySet<number> {
  if (sessionId === undefined) return EMPTY_RESOLUTIONS;
  return storesByClient.get(client)?.sessions.get(sessionId) ?? EMPTY_RESOLUTIONS;
}

/** The exact key `useConversationHistory` reads under, so the write lands in
 * the same cache entry the page's own verdict came from. */
function historyKey(baseUrl: string, sessionId: string): readonly string[] {
  return ["chat", "history", baseUrl, sessionId];
}

function closeVerdict(client: ReturnType<typeof useQueryClient>, key: readonly string[], baseUrl: string, sessionId: string, clarificationId: number): void {
  /* Only the verdict for THIS id closes: a snapshot already naming a newer
   * open clarification must survive — the pick that resolved the old one
   * says nothing about the new. The publish ledger drops the resolved id's
   * generation the same moment, so no late response can resurrect it. */
  resolvePublishedClarification(client, baseUrl, sessionId, clarificationId);
  client.setQueryData<HistoryPage>(key, (page) =>
    page?.pendingClarificationId === clarificationId ? { ...page, pendingClarificationId: null } : page);
  void client.invalidateQueries({ queryKey: key });
}

function useResolutions(client: object, sessionId: string | undefined): ReadonlySet<number> {
  const subscribe = useCallback((notify: () => void) => {
    const listeners = storeOf(client).listeners;
    listeners.add(notify);
    return () => { listeners.delete(notify); };
  }, [client]);
  useSyncExternalStore(subscribe, () => storeOf(client).version, () => 0);
  return resolutionsOf(client, sessionId);
}

export function useClarifyResolution(baseUrl: string, sessionId: string | undefined): ClarifyResolution {
  const client = useQueryClient();
  const resolvedIds = useResolutions(client, sessionId);
  const markResolved = useCallback((clarificationId: number) => {
    if (sessionId === undefined) return;
    recordResolution(client, sessionId, clarificationId);
    closeVerdict(client, historyKey(baseUrl, sessionId), baseUrl, sessionId, clarificationId);
  }, [client, baseUrl, sessionId]);
  return useMemo(() => ({ resolvedIds, markResolved }), [resolvedIds, markResolved]);
}

/** The selection turn's own verdict: a streamed `data-response` part whose
 * envelope declares the result a success — the same semantics the server
 * projection applies (`status "ok"`, or `search_nearby / empty`), so the
 * client and the host can never disagree on whether an id closed. The
 * envelope is contract-validated at the stream boundary; `success` is a plain
 * optional boolean there. */
function carriesSuccess(data: ChatDataPart): boolean {
  return data.success === true;
}

/** Whether any assistant answer inside the pick's turn window declared
 * success. Only streamed content counts — a turn that ended without one
 * (error, refusal, abort) has no success to declare. */
export function selectionSucceededIn(messages: readonly ChatUIMessage[], sinceIndex: number): boolean {
  return messages.slice(sinceIndex).some((message) =>
    message.role === "assistant" && message.parts.some((part) => part.type === "data-response" && carriesSuccess(part.data)));
}

interface PendingPick {
  readonly clarificationId: number;
  /** `messages.length` as the pick fired: everything at or beyond it belongs
   * to the pick's own turn — earlier answers never judge it. */
  readonly sinceIndex: number;
}

interface ResolutionSignal {
  readonly status: ClarifyPickTurn["status"];
  readonly lastPick: ClarifyPickTurn["lastPick"];
  readonly messages: readonly ChatUIMessage[];
}

/** Resolve only the pick's own verdict. The tracker opens exactly once per
 * pick — as the turn GOES busy — and closes on either terminal truth the
 * turn reaches: the transport failing (the pick never settled, the retry
 * path keeps the id open) or the stream settling without a success envelope
 * (the server itself still calls the id open). A plain question sent after a
 * failed pick never re-evaluates anything: the tracker is already closed. */
function settlePending(signal: ResolutionSignal, pending: { current: PendingPick }, markResolved: (id: number) => void): void {
  if (signal.status === "idle" && selectionSucceededIn(signal.messages, pending.current.sinceIndex)) {
    markResolved(pending.current.clarificationId);
  }
}

function trackResolution(signal: ResolutionSignal, pending: { current: PendingPick | undefined }, markResolved: (id: number) => void): void {
  if (signal.status === "busy") {
    const clarificationId = signal.lastPick?.clarificationId;
    if (pending.current === undefined && clarificationId !== undefined) pending.current = { clarificationId, sinceIndex: signal.messages.length };
    return;
  }
  if (pending.current === undefined) return;
  settlePending(signal, { current: pending.current }, markResolved);
  pending.current = undefined;
}

/** Resolve a pick exactly when its own structured result declares success.
 * A failed pick never resolves and stays retryable; a business failure —
 * HTTP 200 whose envelope carries `success: false` — resolves nothing either,
 * so the candidates it re-arms stay open for the retry. */
export function useResolveSucceededPicks(clarifyPick: ClarifyPickTurn, messages: readonly ChatUIMessage[], markResolved: (id: number) => void): void {
  const pending = useRef<PendingPick | undefined>(undefined);
  useEffect(() => {
    trackResolution({ status: clarifyPick.status, lastPick: clarifyPick.lastPick, messages }, pending, markResolved);
  }, [clarifyPick.status, clarifyPick.lastPick, messages, markResolved]);
}
