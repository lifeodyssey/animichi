import type { UIMessage } from "ai";

/** The words of one message. */
export function messageWords(message: UIMessage): string {
  return message.parts.map((part) => (part.type === "text" ? part.text : "")).join("");
}

/** What the visitor last asked on this page. */
export function newestQuestion(messages: readonly UIMessage[]): string | undefined {
  const asked = messages.filter((message) => message.role === "user").at(-1);
  return asked && messageWords(asked);
}
