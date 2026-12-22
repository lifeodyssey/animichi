/**
 * The mount snapshot cache: the mount's first settled history read serves
 * the reconnect reader too — hydration and the active-run attach are the
 * same instant of the same mount, so a second network read would only burn
 * the single-use Turnstile token again. Two invalidations share one step —
 * a live turn starting or the stream closing both drop the snapshot AND
 * advance the epoch, so a read already in flight when the invalidation
 * landed can never settle back into the cache behind it: its stale result
 * would resurrect exactly the history the close just killed.
 */

import type { ConversationHistorySnapshot } from "../ports";

export class MountSnapshots {
  private readonly snapshots = new Map<string, ConversationHistorySnapshot>();
  private readonly epochs = new Map<string, number>();

  cached(sessionId: string): ConversationHistorySnapshot | undefined {
    return this.snapshots.get(sessionId);
  }

  /* The read stamps its launch epoch BEFORE traveling; settling writes
   * only when nothing advanced since — never over a live turn, never over
   * an existing snapshot, never behind a close. */
  launchEpoch(sessionId: string): number {
    return this.epochs.get(sessionId) ?? 0;
  }

  settle(sessionId: string, snapshot: ConversationHistorySnapshot, epoch: number, liveTurn: boolean): void {
    if ((this.epochs.get(sessionId) ?? 0) !== epoch) return;
    if (!liveTurn && !this.snapshots.has(sessionId)) this.snapshots.set(sessionId, snapshot);
  }

  /* Close and live-turn invalidation share one step: drop the snapshot
   * AND advance the epoch. */
  invalidate(sessionId: string): void {
    this.snapshots.delete(sessionId);
    this.epochs.set(sessionId, (this.epochs.get(sessionId) ?? 0) + 1);
  }
}
