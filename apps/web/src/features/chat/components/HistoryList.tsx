import { memo } from "react";
import type { ChatDict } from "../i18n";
import type { ConversationHistoryStatus, HistoryEntry } from "../use-conversation-history";
import { historyReplayCopy } from "../history-replay-copy";
import { routeDocumentKey, supersededFlags } from "../lib/supersession";
import { MESSAGE_LIST_CLASS, MessageText, MessageTurn } from "./MessagePresentation";
import { DataPartCard } from "./DataPartCard";
import { HistoryRestoreNotice } from "./HistoryRestoreNotice";

export interface HistoryListProps {
  readonly entries: readonly HistoryEntry[];
  readonly dict: ChatDict;
  readonly status?: ConversationHistoryStatus;
  /** A new owner-supplied session resets local galleries and expanded places. */
  readonly sessionId?: string;
  readonly onRetry?: () => void;
}

type ItemProps = Pick<HistoryListProps, "dict"> & Readonly<{ entry: HistoryEntry; superseded: boolean }>;

/** An answer with a structured record replays the same card the stream showed,
 * settled. The transcript text rides the card when it is the answer's own
 * message; any other content still shows as its bubble. */
function HistoryItem({ entry, dict, superseded }: ItemProps) {
  const ridesCard = entry.responseData !== undefined && entry.responseData.message === entry.content;
  return <MessageTurn role={entry.role}>
    {entry.content.trim() && !ridesCard ? <MessageText text={entry.content} /> : null}
    {entry.responseData === undefined ? null : <DataPartCard data={entry.responseData} dict={dict} superseded={superseded} pending={false} />}
  </MessageTurn>;
}

function HistoryEntries({ entries, dict, sessionId }: HistoryListProps) {
  const superseded = supersededFlags(entries.map((entry) => entry.responseData === undefined ? undefined : routeDocumentKey(entry.responseData)));
  return <ol key={sessionId} className={`chat-history ${MESSAGE_LIST_CLASS} [&>.chat-message]:[animation:none]!`} aria-label={dict.historyFootprint}>
    {entries.map((entry, index) => <HistoryItem key={entry.id ?? `history-${String(index)}-${entry.role}`} entry={entry} dict={dict} superseded={superseded[index] === true} />)}
  </ol>;
}

/** Static replay: no live region or invented tool playback. Plain-text rows
 * still render as bubbles; answers carrying their structured record replay
 * the card the stream showed, under the same E1 previous-version rule. */
export const HistoryList = memo(function HistoryList(props: HistoryListProps) {
  const { entries, dict, status } = props, copy = historyReplayCopy(dict.locale);
  if (status === "idle" || (status === undefined && entries.length === 0)) return null;
  return <section className="relative grid w-full min-w-0 gap-5 text-fg" aria-label={copy.heading}>
    <p className="text-xs font-medium leading-5 text-muted-fg">{copy.heading}</p>
    <HistoryRestoreNotice {...props} status={status ?? "success"} hasEntries={entries.length > 0} />
    {entries.length > 0 ? <HistoryEntries {...props} /> : status === "success" ? <p className="text-sm leading-6 text-muted-fg">{copy.empty}</p> : null}
  </section>;
});
