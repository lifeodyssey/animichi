import type { UseChatHelpers } from "@ai-sdk/react";
import { useCallback } from "react";
import type { RefObject } from "react";
import { askingTerms } from "./lib/asking-terms";
import type { SessionTracker } from "./native-chat-transport";
import type { ChatUIMessage } from "./use-chat-session";

type ResendHelpers = Pick<UseChatHelpers<ChatUIMessage>, "messages" | "setMessages" | "regenerate">;

function savedMessage(text: string | undefined): ChatUIMessage | undefined {
  return text ? { id: "", role: "user", parts: [{ type: "text", text }] } : undefined;
}

const COUNTED_ID = /^(.*)\.(\d+)$/;

function nextId(id: string): string {
  const [, base = id, count = "1"] = COUNTED_ID.exec(id) ?? [];
  return `${base}.${String(Number(count) + 1)}`;
}

/** The id a failed question is asked again under. It comes of the failure, never of chance: every page that shows one
 * failure then sends one turn key, which the host runs once. The host also keeps a refused key refused for good, so the
 * id holds what the refusal turned on, and changes when that does. A question the host never ran has no operation to
 * name its failure by, only the id it was refused under. */
function retryId({ turn, operationId }: SessionTracker, refusedId: string): string {
  const failed = turn ? turn.operationId : operationId;
  return failed ? `retry-${failed}-${askingTerms()}` : nextId(refusedId);
}

/** The newest question, without the answer that failed it, under a new id: the turn key derives from that id.
 * A reloaded page holds no question of its own, and asks the one its conversation saved. */
function underNewKey(messages: readonly ChatUIMessage[], saved: string | undefined, tracker: SessionTracker): ChatUIMessage[] | undefined {
  const index = messages.map((message) => message.role).lastIndexOf("user");
  const question = messages[index] ?? savedMessage(saved);
  return question && [...messages.slice(0, Math.max(index, 0)), { ...question, id: retryId(tracker, question.id) }];
}

/** Once a saved question is asked again, the page shows the new asking in its place. */
function replaceSaved(ref: RefObject<SessionTracker>, messages: readonly ChatUIMessage[]): void {
  if (messages.some((message) => message.role === "user")) return;
  ref.current.replacedOperationId = ref.current.operationId;
}

/** Send the newest question again, with whatever its request carried besides the messages: under the key it has, or
 * under a new one. There may be no question to ask anew, and then nothing is sent. */
export function useTurnResend({ messages, setMessages, regenerate }: ResendHelpers, ref: RefObject<SessionTracker>) {
  const resend = useCallback(() => regenerate({ body: ref.current.turn?.body }), [regenerate, ref]);
  const ask = useCallback((reissued: ChatUIMessage[]) => { setMessages(reissued); return resend(); }, [setMessages, resend]);
  const resendAnew = useCallback((saved?: string) => {
    const reissued = underNewKey(messages, saved, ref.current);
    if (reissued) replaceSaved(ref, messages);
    return reissued && ask(reissued);
  }, [ref, messages, ask]);
  return { resend, resendAnew };
}
