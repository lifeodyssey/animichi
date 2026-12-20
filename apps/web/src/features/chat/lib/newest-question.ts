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

/** What the visitor last asked that the host has answered on this page — the
 * newest user question followed by an assistant message. Terminal state only:
 * while its turn runs there is no answer, so it changes exactly when the
 * answer arrives, never mid-flight. */
export function newestAnsweredQuestion(messages: readonly UIMessage[]): string | undefined {
  const lastAssistant = messages.map((message) => message.role).lastIndexOf("assistant");
  if (lastAssistant < 0) return undefined;
  const asked = messages.slice(0, lastAssistant).filter((message) => message.role === "user").at(-1);
  return asked && messageWords(asked);
}
