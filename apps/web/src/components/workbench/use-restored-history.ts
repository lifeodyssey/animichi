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

function readHistory(workbench: V4RuntimePorts["workbench"], sessionId: string, signal: AbortSignal, live: () => boolean, apply: (entries: readonly ConversationTranscriptEntry[]) => void): void {
  const read = workbench.readConversationHistory?.bind(workbench);
  if (read === undefined) return;
  void read(sessionId, signal).then((snapshot) => {
    if (!signal.aborted && live()) apply(snapshot.messages);
  }, () => undefined);
}

/* The effect's body, factored out of the hook: the reset precedes the
 * read so a changing session never wears the previous one's rows, and
 * the abort kills the in-flight GET before its resolution can land. */
function hydrationEffect(workbench: V4RuntimePorts["workbench"], sessionId: string, skip: boolean, setRestored: (entries: readonly ConversationTranscriptEntry[]) => void): () => void {
  const controller = new AbortController();
  let live = true;
  setRestored([]);
  if (!skip) readHistory(workbench, sessionId, controller.signal, () => live, setRestored);
  return () => { live = false; controller.abort(); };
}

export function useRestoredHistory(workbench: V4RuntimePorts["workbench"], sessionId: string, skip: boolean): readonly ConversationTranscriptEntry[] {
  const [restored, setRestored] = useState<readonly ConversationTranscriptEntry[]>([]);
  useEffect(() => hydrationEffect(workbench, sessionId, skip, setRestored), [workbench, sessionId, skip]);
  return restored;
}
