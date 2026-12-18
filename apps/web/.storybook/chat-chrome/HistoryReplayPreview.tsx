import { useState } from "react";
import { ConversationList } from "../../src/features/chat/components/ConversationList";
import type { ConversationListProps } from "../../src/features/chat/components/ConversationList";

/** Explicit outcomes only: retry enters waiting. */
export function HistoryReplayPreview(props: Omit<ConversationListProps, "messages">) {
  const [status, setStatus] = useState(props.historyStatus);
  const onRetry = () => { props.onRetry?.(); setStatus("loading"); };
  return <div style={{ width: "min(620px, calc(100vw - 80px))", maxWidth: "100%" }}><ConversationList {...props} messages={[]} status="ready" historyStatus={status} onRetry={props.onRetry ? onRetry : undefined} /></div>;
}
