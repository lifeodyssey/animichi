import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { HistoryPage } from "../use-conversation-history";
import type { ClarifyPickTurn } from "./use-clarify-pick";

/**
 * Session-shared record of clarifications THIS session resolved. A
 * successful pick closes its id server-side, but nothing re-reads history
 * on that event by itself: the verdict cache is 30 seconds stale, a fresh
 * stream row never reads the verdict at all, and the owning card's `chosen`
 * phase lives in one component instance. The registry closes every card
 * carrying the resolved id — across turns, across rows, across remounts —
 * from the moment the pick succeeds — through a per-client session
 * registry, because a remount over the same cache must find the id closed
 * even while the verdict re-read it triggers still answers stale. The
 * QueryClient write `markResolved` also performs keeps the same cache
 * entry the page reads the verdict from closed in the meantime.
 */
export interface ClarifyResolution {
  readonly resolvedIds: ReadonlySet<number>;
  readonly markResolved: (clarificationId: number) => void;
}

/** The record lives exactly as long as the QueryClient does: keyed by the
 * client itself so a remount over the same production cache finds the id
 * closed even while the verdict re-read it triggers still answers stale,
 * while a new client — a fresh visit, a fresh test — starts clean. */
const resolutionsByClient = new WeakMap<object, Map<string, Set<number>>>();

function recordResolution(client: object, sessionId: string, clarificationId: number): void {
  const bySession = resolutionsByClient.get(client) ?? new Map<string, Set<number>>();
  const set = bySession.get(sessionId) ?? new Set<number>();
  set.add(clarificationId);
  bySession.set(sessionId, set);
  resolutionsByClient.set(client, bySession);
}

function resolutionsOf(client: object, sessionId: string | undefined): ReadonlySet<number> {
  if (sessionId === undefined) return new Set();
  return resolutionsByClient.get(client)?.get(sessionId) ?? new Set();
}

/** The exact key `useConversationHistory` reads under, so the write lands in
 * the same cache entry the page's own verdict came from. */
function historyKey(baseUrl: string, sessionId: string): readonly string[] {
  return ["chat", "history", baseUrl, sessionId];
}

function useResolutionState(client: object, sessionId: string | undefined): { resolvedIds: ReadonlySet<number>; add: (id: number) => void } {
  const [local, setLocal] = useState<ReadonlySet<number>>(new Set());
  const add = useCallback((id: number) => {
    if (sessionId !== undefined) recordResolution(client, sessionId, id);
    setLocal((current) => current.has(id) ? current : new Set([...current, id]));
  }, [client, sessionId]);
  return { resolvedIds: new Set([...resolutionsOf(client, sessionId), ...local]), add };
}

function closeVerdict(client: ReturnType<typeof useQueryClient>, key: readonly string[], clarificationId: number): void {
  /* Only the verdict for THIS id closes: a snapshot already naming a newer
   * open clarification must survive — the pick that resolved the old one
   * says nothing about the new. */
  client.setQueryData<HistoryPage>(key, (page) =>
    page?.pendingClarificationId === clarificationId ? { ...page, pendingClarificationId: null } : page);
  void client.invalidateQueries({ queryKey: key });
}

export function useClarifyResolution(baseUrl: string, sessionId: string | undefined): ClarifyResolution {
  const client = useQueryClient();
  const { resolvedIds, add } = useResolutionState(client, sessionId);
  const markResolved = useCallback((clarificationId: number) => {
    add(clarificationId);
    if (sessionId !== undefined) closeVerdict(client, historyKey(baseUrl, sessionId), clarificationId);
  }, [add, client, baseUrl, sessionId]);
  return useMemo(() => ({ resolvedIds, markResolved }), [resolvedIds, markResolved]);
}

/** Detect the pick's success — busy settling back to idle is the shared
 * watcher's verdict for a turn that went active and returned error-free —
 * and resolve its clarification once. A failed pick never resolves: the
 * retry path keeps the id open. */
export function useResolveSucceededPicks(clarifyPick: ClarifyPickTurn, markResolved: (id: number) => void): void {
  const wasBusy = useRef(false);
  useEffect(() => {
    if (clarifyPick.status === "busy") { wasBusy.current = true; return; }
    if (!wasBusy.current || clarifyPick.status !== "idle") return;
    wasBusy.current = false;
    const id = clarifyPick.lastPick?.clarificationId;
    if (id !== undefined) markResolved(id);
  }, [clarifyPick.status, clarifyPick.lastPick, markResolved]);
}
