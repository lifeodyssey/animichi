/**
 * `useRestoredHistory` — the reload hydration hook, split out of
 * `AgentBridgeHost` so the wiring file stays inside its line budget.
 * Three disciplines hold here:
 *
 * - the read carries an `AbortController` whose signal dies with the
 *   effect cleanup, so a torn-down mount never pumps a stale transcript
 *   into a session that already moved on;
 * - the snapshot is applied verbatim — INCLUDING the empty one — and a
 *   session change resets the rows first, so the previous session's
 *   words never bleed into a fresh conversation;
 * - the handoff entry skips the read entirely: its conversation starts
 *   with the question, not with history.
 */

import { useEffect, useState } from "react";
import type { ConversationHistorySnapshot, ConversationTranscriptEntry, PendingClarificationView, V4RuntimePorts } from "../../platform/ports";
import { stripOverlap } from "./conversation-timeline";

/** The hydration seam's full yield: the trimmed transcript prefix plus the
 * pending clarification the server still holds open — the only warrant a
 * reloaded chip row may render clickable under. */
export interface RestoredHistory {
  readonly entries: readonly ConversationTranscriptEntry[];
  readonly pendingClarification: PendingClarificationView | undefined;
  readonly restoredSearchResults: ConversationHistorySnapshot["restoredSearchResults"];
}

const EMPTY_RESTORED: RestoredHistory = { entries: [], pendingClarification: undefined, restoredSearchResults: undefined };

/* The seam trim runs EXACTLY HERE, once, at the settlement instant: the
 * snapshot's tail is stripped against the live entries as they are right
 * now, and the result is stored already-settled. Nothing re-strips later,
 * so an intentional repeat the visitor sends after hydration can never
 * eat a restored row. */
function readHistory(workbench: V4RuntimePorts["workbench"], sessionId: string, signal: AbortSignal, live: () => boolean, liveEntries: () => readonly { role: string; text: string }[], apply: (snapshot: ConversationHistorySnapshot) => void): void {
  const read = workbench.readConversationHistory?.bind(workbench);
  if (read === undefined) return;
  void read(sessionId, signal).then((snapshot) => {
    if (!signal.aborted && live()) apply(snapshot);
  }, () => undefined);
}

/* The effect's body, factored out of the hook: the reset precedes the
 * read so a changing session never wears the previous one's rows, and
 * the abort kills the in-flight GET before its resolution can land. */
function hydrationEffect(workbench: V4RuntimePorts["workbench"], sessionId: string, skip: boolean, liveEntries: () => readonly { role: string; text: string }[], setRestored: (next: RestoredHistory) => void): () => void {
  const controller = new AbortController();
  let live = true;
  setRestored(EMPTY_RESTORED);
  const apply = (snapshot: ConversationHistorySnapshot): void => {
    setRestored({ entries: stripOverlap(snapshot.messages, liveEntries()), pendingClarification: snapshot.pendingClarification, restoredSearchResults: snapshot.restoredSearchResults });
  };
  if (!skip) readHistory(workbench, sessionId, controller.signal, () => live, liveEntries, apply);
  return () => { live = false; controller.abort(); };
}

export function useRestoredHistory(workbench: V4RuntimePorts["workbench"], sessionId: string, skip: boolean, liveEntries: () => readonly { role: string; text: string }[]): RestoredHistory {
  const [restored, setRestored] = useState<RestoredHistory>(EMPTY_RESTORED);
  useEffect(() => hydrationEffect(workbench, sessionId, skip, liveEntries, setRestored), [workbench, sessionId, skip, liveEntries]);
  return restored;
}
