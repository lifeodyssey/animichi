import type { ChatUIMessage } from "../use-chat-session";
import type { HistoryEntry } from "../use-conversation-history";
import { hasVisibleAnswer, rendersAnything } from "./message-visibility";

/**
 * The one ordering the conversation is displayed in (E1's "each round once, in
 * commit order"). The restored stream REPLAYS operations the transcript already
 * knows, so their rows are merged by operation identity instead of being
 * rendered as two independent lists: a deterministic selection that followed a
 * model answer keeps its true position behind that answer, never ahead of it,
 * and an operation the stream shows never appears twice.
 */
export type ConversationRow =
  | Readonly<{ kind: "history"; entry: HistoryEntry; key: string }>
  | Readonly<{ kind: "stream"; messages: readonly ChatUIMessage[]; key: string }>;

interface StreamBlock {
  readonly key: string;
  readonly operationId: string | undefined;
  readonly messages: readonly ChatUIMessage[];
}

interface BlockDraft {
  key: string;
  operationId: string | undefined;
  users: ChatUIMessage[];
  messages: ChatUIMessage[];
}

/** A replay cut short after step markers and hidden tool frames renders
 * nothing at all (`MessageRow` filters exactly those): it joins no block, so
 * the transcript keeps the stage until real content lands. */
function isVisible(message: ChatUIMessage): boolean {
  return rendersAnything(message);
}

function assistantBlock(drafts: ReadonlyMap<string, BlockDraft>, message: ChatUIMessage): BlockDraft {
  const key = `stream-${message.id}`;
  return drafts.get(key) ?? { key, operationId: message.id, users: [], messages: [] };
}

interface Blocker {
  readonly drafts: Map<string, BlockDraft>;
  readonly order: BlockDraft[];
  echo?: BlockDraft;
}

function echoOf(blocker: Blocker, message: ChatUIMessage): BlockDraft {
  const echo = blocker.echo ?? { key: `stream-tail-${message.id}`, operationId: undefined, users: [], messages: [] };
  echo.users.push(message);
  blocker.echo = echo;
  if (!blocker.order.includes(echo)) blocker.order.push(echo);
  return echo;
}

function collectAssistant(blocker: Blocker, message: ChatUIMessage): void {
  if (!isVisible(message)) return;
  const draft = assistantBlock(blocker.drafts, message);
  draft.messages.push(message);
  if (blocker.echo) { draft.users.push(...blocker.echo.users); blocker.order.splice(blocker.order.indexOf(blocker.echo), 1); blocker.echo = undefined; }
  if (!blocker.order.includes(draft)) blocker.order.push(draft);
  blocker.drafts.set(draft.key, draft);
}

/** The user echo precedes its answer inside the turn the answer opens; an
 * unanswered echo is its own trailing block. */
function streamDrafts(messages: readonly ChatUIMessage[]): BlockDraft[] {
  const blocker: Blocker = { drafts: new Map(), order: [] };
  for (const message of messages) {
    if (message.role === "user") echoOf(blocker, message);
    else collectAssistant(blocker, message);
  }
  return blocker.order;
}

function streamBlocks(messages: readonly ChatUIMessage[]): StreamBlock[] {
  return streamDrafts(messages).map((draft) => ({ key: draft.key, operationId: draft.operationId, messages: [...draft.users, ...draft.messages] }));
}

/** The identity a stream block is keyed by: the model operation id for model
 * turns, the deterministic commitment's entry id for selections — the same id
 * the selection's settled stream opens with. */
function streamIdentity(entry: HistoryEntry): string | undefined {
  return entry.operationId ?? entry.entryId;
}

function historyKey(entry: HistoryEntry, index: number): string {
  return `history-${entry.operationId ?? `detached-${String(index)}`}-${String(index)}`;
}

/** A stream block replaces the history rows it actually shows: the assistant
 * turn it replays always, the question only when its own echo carries one —
 * the restore stream projects the assistant alone, and swallowing the saved
 * question then would erase it from the page. */
/** Covering the saved ANSWER is stricter than rendering: a skeleton or a
 * bare text-start shows working, not the answer, so the transcript row stays
 * beside the stream until the block shows what the answer actually is. */
function coversAnswer(block: StreamBlock): boolean {
  return block.messages.some((message) => message.role === "assistant" && hasVisibleAnswer(message));
}

function blockCoversEntry(block: StreamBlock, entry: HistoryEntry): boolean {
  if (entry.role === "user") return block.messages.some((message) => message.role === "user");
  return coversAnswer(block);
}

function mergeEntry(rows: ConversationRow[], blocks: ReadonlyMap<string, StreamBlock>, inserted: Set<string>, entry: HistoryEntry, index: number): void {
  const identity = streamIdentity(entry);
  const block = identity === undefined ? undefined : blocks.get(identity);
  if (block === undefined) { rows.push({ kind: "history", entry, key: historyKey(entry, index) }); return; }
  if (!blockCoversEntry(block, entry)) rows.push({ kind: "history", entry, key: historyKey(entry, index) });
  if (inserted.has(block.key)) return;
  inserted.add(block.key);
  rows.push({ kind: "stream", messages: block.messages, key: block.key });
}

function trailingRows(blocks: readonly StreamBlock[], inserted: ReadonlySet<string>): ConversationRow[] {
  return blocks.flatMap((block) => inserted.has(block.key) ? [] : [{ kind: "stream" as const, messages: block.messages, key: block.key }]);
}

/**
 * Rows in transcript order: an operation the stream covers gives way to the
 * stream's own block, inserted where its history rows stood; operationless
 * rows — deterministic selections above all — stay exactly where they were
 * committed. Stream blocks without history rows (this mount's own turns)
 * follow in stream order.
 */
export function mergeConversation(entries: readonly HistoryEntry[], messages: readonly ChatUIMessage[]): ConversationRow[] {
  const blocks = streamBlocks(messages);
  const byOperation = new Map(blocks.flatMap((block) => block.operationId === undefined ? [] : [[block.operationId, block]]));
  const rows: ConversationRow[] = [];
  const inserted = new Set<string>();
  entries.forEach((entry, index) => { mergeEntry(rows, byOperation, inserted, entry, index); });
  return [...rows, ...trailingRows(blocks, inserted)];
}
