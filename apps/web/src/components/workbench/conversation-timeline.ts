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

/* The hydration race: a visitor typing while the history GET is in flight
 * lands their own turn in the SAME snapshot the GET resolves with — the
 * edge already persisted it. The leading live entries then duplicate the
 * restored tail verbatim, so the overlap is stripped exactly at the seam:
 * the longest suffix of restored rows pairwise equal (role AND text) to a
 * prefix of the live sequence drops, and each exchange renders once. The
 * same seam covers a reconnect replaying an assistant bubble the restored
 * history already carried. */
function rowMatches(row: RestoredLine | undefined, live: { role: string; text: string } | undefined): boolean {
  return row !== undefined && live !== undefined && row.role === live.role && row.text === live.text;
}

function suffixMatchesPrefix(restored: readonly RestoredLine[], live: readonly { role: string; text: string }[], length: number): boolean {
  for (let index = 0; index < length; index += 1) {
    if (!rowMatches(restored[restored.length - length + index], live[index])) return false;
  }
  return true;
}

function overlapLength(restored: readonly RestoredLine[], live: readonly { role: string; text: string }[]): number {
  for (let length = Math.min(restored.length, live.length); length > 0; length -= 1) {
    if (suffixMatchesPrefix(restored, live, length)) return length;
  }
  return 0;
}

/* Exported for the hydration hook's ONE-SHOT seam trim: the strip runs
 * exactly once, at the instant the history read resolves — re-running it
 * on every render would eat the visitor's intentional repeats forever. */
export function stripOverlap(restored: readonly RestoredLine[], live: readonly { role: string; text: string }[]): readonly RestoredLine[] {
  return restored.slice(0, restored.length - overlapLength(restored, live));
}

/* The live interleaving in render order, without any restored prefix —
 * what the seam trim compares the snapshot's tail against. The caller's
 * persistent anchor map is copied in: a fresh one would float every
 * answer to the tail and misread a multi-turn race as one block, while
 * sharing the original would let this reader mutate the host's memory. */
export function liveEntriesOf(userMessages: readonly WorkbenchMessage[], assistantMessages: readonly AssistantLine[], anchors: ReadonlyMap<string, number>): readonly { role: string; text: string }[] {
  const placed = placeAll(assistantMessages, new Map(anchors), userMessages.length);
  return liveSequence(userMessages, placed);
}

/* The reconnect lane replays answers the persisted history already
 * carries. Only entries the reconnect produced (the `reconnect-` prefix
 * the edge adapter mints) may deduplicate against restored rows: the live
 * copy wins because it is the stream's freshest text, and ordinary turns
 * never touch the restored prefix. */
function reconnectTexts(assistantMessages: readonly AssistantLine[]): ReadonlySet<string> {
  return new Set(assistantMessages.filter((message) => message.id.startsWith("reconnect-")).map((message) => message.text));
}

function stripReconnected(restored: readonly RestoredLine[], texts: ReadonlySet<string>): readonly RestoredLine[] {
  let cut = restored.length;
  while (cut > 0) {
    const row: RestoredLine | undefined = restored[cut - 1];
    if (row?.role !== "assistant" || !texts.has(row.text)) break;
    cut -= 1;
  }
  return restored.slice(0, cut);
}

function liveSequence(userMessages: readonly WorkbenchMessage[], placed: readonly PlacedAssistant[]): readonly { role: string; text: string }[] {
  const sequence: { role: string; text: string }[] = [...anchoredAt(placed, 0).map((item) => item.entry)];
  userMessages.forEach((message, index) => {
    sequence.push(message, ...anchoredAt(placed, index + 1).map((item) => item.entry));
  });
  sequence.push(...placed.filter((item) => item.anchor > userMessages.length).map((item) => item.entry));
  return sequence;
}

export function conversationTimeline(
  userMessages: readonly WorkbenchMessage[], assistantMessages: readonly AssistantLine[], anchors: Map<string, number>, restored: readonly RestoredLine[] = [],
): readonly WorkbenchMessage[] {
  const placed = placeAll(assistantMessages, anchors, userMessages.length);
  const deduped = stripReconnected(restored, reconnectTexts(assistantMessages));
  const timeline = prefixOf(deduped, placed);
  interleaveLive(timeline, userMessages, placed);
  return timeline;
}

/* What precedes every live turn: the restored history verbatim, then any
 * anchor-zero answers that pre-date the first user turn. */
function prefixOf(restored: readonly RestoredLine[], placed: readonly PlacedAssistant[]): WorkbenchMessage[] {
  return [...restored.map(restoredEntry), ...anchoredAt(placed, 0).map((item) => item.entry)];
}
