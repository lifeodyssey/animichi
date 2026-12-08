import type { UseChatHelpers } from "@ai-sdk/react";
import { generateId } from "ai";
import { useCallback } from "react";
import type { RefObject } from "react";
import type { SessionTracker } from "./native-chat-transport";
import type { ChatUIMessage } from "./use-chat-session";

type ResendHelpers = Pick<UseChatHelpers<ChatUIMessage>, "messages" | "setMessages" | "regenerate">;

function savedMessage(text: string | undefined): Omit<ChatUIMessage, "id"> | undefined {
  return text ? { role: "user", parts: [{ type: "text", text }] } : undefined;
}

/** The newest question, without the answer that failed it, under a new id: the turn key derives from that id.
 * A reloaded page holds no question of its own, and asks the one its conversation saved. */
function underNewKey(messages: readonly ChatUIMessage[], saved: string | undefined): ChatUIMessage[] | undefined {
  const index = messages.map((message) => message.role).lastIndexOf("user");
  const question = messages[index] ?? savedMessage(saved);
  return question && [...messages.slice(0, Math.max(index, 0)), { ...question, id: generateId() }];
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
    const reissued = underNewKey(messages, saved);
    if (reissued) replaceSaved(ref, messages);
    return reissued && ask(reissued);
  }, [ref, messages, ask]);
  return { resend, resendAnew };
}
