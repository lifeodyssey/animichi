import type { QueryClient } from "@tanstack/react-query";
import type { HistoryPage } from "../use-conversation-history";
import { clarifyIdOf } from "./clarification-ids";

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

export function ledgerOf(client: QueryClient, baseUrl: string, sessionId: string): PublishLedger {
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

export function guardVerdict(client: QueryClient, baseUrl: string, sessionId: string, startedAtSeq: number, result: HistoryPage): HistoryPage {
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
