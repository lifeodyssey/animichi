/**
 * The conversation timeline — the pure interleaving rules of the
 * workbench transcript, split out of the host so the wiring file stays
 * inside its line budget. Three placements decide the read order:
 *
 * - every assistant message is anchored after the count of LIVE user
 *   turns already in flight when its id first arrived, so a multi-turn
 *   dialogue reads [user1, assistant1, user2, assistant2];
 * - anchor zero (an answer that pre-dates every user turn, the replayed
 *   seed or the restored history) leads the timeline — appending it
 *   after the loop would rewrite the past;
 * - restored history entries precede everything live and are exempt from
 *   the anchoring game entirely: they ARE the past, verbatim.
 */

import type { WorkbenchMessage } from "./ChatTranscript";

export interface AssistantLine {
  readonly id: string;
  readonly text: string;
}

export interface PlacedAssistant {
  readonly anchor: number;
  readonly entry: WorkbenchMessage;
}

/* The anchors memo mutates only on a new id's first sighting — the derived
 * timeline itself is pure. */
function anchorOf(anchors: Map<string, number>, id: string, userCount: number): number {
  const existing = anchors.get(id);
  if (existing !== undefined) return existing;
  anchors.set(id, userCount);
  return userCount;
}

function assistantEntry(anchors: Map<string, number>, message: AssistantLine, userCount: number): PlacedAssistant {
  return { anchor: anchorOf(anchors, message.id, userCount), entry: { id: `assistant-${message.id}`, role: "assistant", text: message.text } };
}

function anchoredAt(placed: readonly PlacedAssistant[], anchor: number): readonly PlacedAssistant[] {
  return placed.filter((item) => item.anchor === anchor);
}

function restoredEntry(entry: { readonly id: string; readonly role: "user" | "assistant"; readonly text: string }): WorkbenchMessage {
  return { id: `restored-${entry.id}`, role: entry.role, text: entry.text };
}

function interleaveLive(timeline: WorkbenchMessage[], userMessages: readonly WorkbenchMessage[], placed: readonly PlacedAssistant[]): void {
  userMessages.forEach((message, index) => {
    timeline.push(message, ...anchoredAt(placed, index + 1).map((item) => item.entry));
  });
  timeline.push(...placed.filter((item) => item.anchor > userMessages.length).map((item) => item.entry));
}

export interface RestoredLine { readonly id: string; readonly role: "user" | "assistant"; readonly text: string }

function placeAll(assistantMessages: readonly AssistantLine[], anchors: Map<string, number>, userCount: number): readonly PlacedAssistant[] {
  return assistantMessages.map((message) => assistantEntry(anchors, message, userCount));
}

export function conversationTimeline(
  userMessages: readonly WorkbenchMessage[], assistantMessages: readonly AssistantLine[], anchors: Map<string, number>, restored: readonly RestoredLine[] = [],
): readonly WorkbenchMessage[] {
  const placed = placeAll(assistantMessages, anchors, userMessages.length);
  const timeline = prefixOf(restored, placed);
  interleaveLive(timeline, userMessages, placed);
  return timeline;
}

/* What precedes every live turn: the restored history verbatim, then any
 * anchor-zero answers that pre-date the first user turn. */
function prefixOf(restored: readonly RestoredLine[], placed: readonly PlacedAssistant[]): WorkbenchMessage[] {
  return [...restored.map(restoredEntry), ...anchoredAt(placed, 0).map((item) => item.entry)];
}
