import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { latestOwnClarification } from "./lib/clarification-ids";
import { isTurnActive } from "./lib/turn-gate";
import type { ChatSession } from "./use-chat-session";
import type { ConversationHistory } from "./use-conversation-history";
import { publishPendingClarification } from "./use-conversation-history";

/**
 * The verdict-synchronization hooks of the chat page: a restore caught
 * mid-operation re-reads the verdict once that operation truly ends, a
 * finished stream re-verifies the verdict it implied against the server's
 * own read, and the newest own clarification publishes ahead of any read.
 */

/** A restore whose snapshot caught the operation still RUNNING holds a
 * verdict from before its clarify card existed: `null`, which would lock the
 * card the stream then delivers. The verdict is re-read exactly once per
 * snapshot — and only once the operation's stream has truly ENDED, never
 * when the SDK's `ready` merely reflects a reconnect still waiting for its
 * response headers: a re-read fired that early consumes the one latch with
 * a verdict that cannot have moved yet. A completed replay whose snapshot
 * was already final never earns this read, and neither does any other turn. */
function shouldRefetch(streamEnded: ChatSession["streamEnded"], history: ConversationHistory, latch: string, latched: string | undefined): boolean {
  if (latched === latch || history.run?.status !== "running") return false;
  return streamEnded(history.run.run_id);
}

function stepRestoreRefetch(streamEnded: ChatSession["streamEnded"], history: ConversationHistory, latched: { current: string | undefined }): void {
  if (history.status !== "success" || history.run === null) return;
  const latch = `${String(history.revision)}:${history.run.run_id}`;
  if (!shouldRefetch(streamEnded, history, latch, latched.current)) return;
  latched.current = latch;
  history.retry();
}

export function useRunningRestoreRefetch(chat: ChatSession, history: ConversationHistory): void {
  const latched = useRef<string | undefined>(undefined);
  const { streamEnded, streamEndCount } = chat;
  useEffect(() => {
    void streamEndCount;
    stepRestoreRefetch(streamEnded, history, latched);
  }, [streamEnded, streamEndCount, history]);
}

/** The snapshot already knows this operation's outcome — a structured answer
 * or even just its settled rows — so re-reading the verdict for it would
 * spend a network request to learn nothing. */
function snapshotCovers(history: ConversationHistory, operationId: string): boolean {
  if (history.run?.run_id === operationId && history.run.status !== "running") return true;
  return history.entries.some((entry) => entry.role === "assistant" && entry.operationId === operationId);
}

/** What the verdict refresh decides for one stream that just ENDED:
 * `undefined` — nothing to do; a string — the latch under which one
 * verdict re-read is owed. */
function refreshWarrant(chat: ChatSession, history: ConversationHistory, operationId: string | undefined): string | undefined {
  if (operationId === undefined || history.status !== "success") return undefined;
  /* Every warrant here is a verdict that can only have moved once the
   * stream truly ENDED — activity alone is mid-write, and a re-read fired
   * mid-stream consumes the latch with a verdict that cannot have moved.
   * The transport's byte-exact end fires before the SDK has folded the
   * stream's final frames into `messages`, so the verdict itself is judged
   * only once the SDK calls the turn settled: by then the publish frames
   * the stream ended with are visible to `latestOwnClarification`. */
  if (isTurnActive(chat.status) || !chat.streamEnded(operationId)) return undefined;
  /* A read already in flight — the remount's own invalidation refetch, or
   * one the publish scheduled — answers the same verdict question when it
   * resolves, at zero extra reads. The effect re-evaluates the moment it
   * lands, so a read that comes back STILL not covering the operation earns
   * the retry then and not before. */
  if (history.isRefetching) return undefined;
  if (chat.isOwnOperation(operationId)) return ownTurnWarrant(chat, history, operationId);
  return replayWarrant(history, operationId);
}

/** The replayed stream belongs to no turn this mount posted (the visitor
 * detoured mid-answer): its clarify card cannot ride this page's freshness,
 * and unless the cached snapshot already covers the operation its verdict
 * may predate the card entirely — one re-read is owed. An in-flight
 * operation belongs to the running-restore re-read instead, which owns the
 * latch for as long as the snapshot still shows it running. */
function replayWarrant(history: ConversationHistory, operationId: string): string | undefined {
  if (history.run?.run_id === operationId && history.run.status === "running") return undefined;
  if (snapshotCovers(history, operationId)) return undefined;
  return `replay:${operationId}`;
}

/** This mount's own turn settled without offering a new clarification while
 * the cache still names an older one open. The typed follow-up may have
 * closed that offer server-side (a resolved search answer) or left it alone
 * (plain prose) — the stream itself says neither, so the server's verdict
 * decides: one re-read, never a blind local clear. Selection turns are
 * exempt: their verdict already flows back through the resolution channel,
 * and a turn the server never stamped carries no operation id to latch. */
function ownTurnWarrant(chat: ChatSession, history: ConversationHistory, operationId: string): string | undefined {
  if (history.pendingClarificationId === null) return undefined;
  const latest = latestOwnClarification(chat.messages, chat.isOwnOperation);
  if (latest?.operationId === operationId) return undefined;
  const body = chat.postedTurn()?.body;
  if (body !== undefined && typeof body === "object" && ("clarification_id" in body || "selected_point_ids" in body)) return undefined;
  return `own:${operationId}`;
}

function stepVerdictRefresh(chat: ChatSession, history: ConversationHistory, latched: Set<string>): void {
  const warrant = refreshWarrant(chat, history, chat.operationIdOf());
  if (warrant === undefined || latched.has(warrant)) return;
  latched.add(warrant);
  history.retry();
}

/** One verdict re-read per stream-end warrant, latched so a converging cache
 * never retriggers it and no two ends of the same operation re-read twice. */
export function useStreamVerdictRefresh(chat: ChatSession, history: ConversationHistory): void {
  const latched = useRef(new Set<string>()), chatRef = useRef(chat);
  chatRef.current = chat;
  const { status, streamEndCount } = chat;
  useEffect(() => {
    void streamEndCount;
    if (!isTurnActive(status)) stepVerdictRefresh(chatRef.current, history, latched.current);
  }, [status, streamEndCount, history]);
}

/** Publish the page's own newest clarification into the history cache the
 * moment its frame streams: the server's projection can never reopen what a
 * newer own offer replaced, so this verdict is newer than anything the cached
 * snapshot knows. The write refetches nothing on the page itself — it already
 * knows — but invalidates without refetching so a remount over the same
 * production client re-verifies instead of inheriting the snapshot's
 * staleness, while never locking the new card it just learned about. */
function publishOnce(client: ReturnType<typeof useQueryClient>, baseUrl: string, sessionId: string | undefined, latest: ReturnType<typeof latestOwnClarification>, published: { current: string | undefined }): void {
  const key = `${sessionId ?? ""}:${String(latest?.clarificationId ?? "")}`;
  if (sessionId === undefined || latest === undefined || published.current === key) return;
  published.current = key;
  publishPendingClarification(client, baseUrl, sessionId, latest.clarificationId, latest.operationId);
}

export function useOwnClarificationPublish(chat: ChatSession, baseUrl: string, sessionId: string | undefined): void {
  const client = useQueryClient();
  const latest = latestOwnClarification(chat.messages, chat.isOwnOperation);
  const published = useRef<string | undefined>(undefined);
  useEffect(() => { publishOnce(client, baseUrl, sessionId, latest, published); }, [client, baseUrl, sessionId, latest]);
}
