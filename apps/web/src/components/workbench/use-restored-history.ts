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
import type { ConversationTranscriptEntry, V4RuntimePorts } from "../../platform/ports";
import { stripOverlap } from "./conversation-timeline";

/* The seam trim runs EXACTLY HERE, once, at the settlement instant: the
 * snapshot's tail is stripped against the live entries as they are right
 * now, and the result is stored already-settled. Nothing re-strips later,
 * so an intentional repeat the visitor sends after hydration can never
 * eat a restored row. */
function readHistory(workbench: V4RuntimePorts["workbench"], sessionId: string, signal: AbortSignal, live: () => boolean, liveEntries: () => readonly { role: string; text: string }[], apply: (entries: readonly ConversationTranscriptEntry[]) => void): void {
  const read = workbench.readConversationHistory?.bind(workbench);
  if (read === undefined) return;
  void read(sessionId, signal).then((snapshot) => {
    if (!signal.aborted && live()) apply(stripOverlap(snapshot.messages, liveEntries()));
  }, () => undefined);
}

/* The effect's body, factored out of the hook: the reset precedes the
 * read so a changing session never wears the previous one's rows, and
 * the abort kills the in-flight GET before its resolution can land. */
function hydrationEffect(workbench: V4RuntimePorts["workbench"], sessionId: string, skip: boolean, liveEntries: () => readonly { role: string; text: string }[], setRestored: (entries: readonly ConversationTranscriptEntry[]) => void): () => void {
  const controller = new AbortController();
  let live = true;
  setRestored([]);
  if (!skip) readHistory(workbench, sessionId, controller.signal, () => live, liveEntries, setRestored);
  return () => { live = false; controller.abort(); };
}

export function useRestoredHistory(workbench: V4RuntimePorts["workbench"], sessionId: string, skip: boolean, liveEntries: () => readonly { role: string; text: string }[]): readonly ConversationTranscriptEntry[] {
  const [restored, setRestored] = useState<readonly ConversationTranscriptEntry[]>([]);
  useEffect(() => hydrationEffect(workbench, sessionId, skip, liveEntries, setRestored), [workbench, sessionId, skip, liveEntries]);
  return restored;
}
