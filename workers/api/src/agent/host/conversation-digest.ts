import { trustedText } from "@animichi/agent";
import { ChatResponseDataPart } from "@animichi/contract";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { closurePayload, messageText } from "../views/public-content.ts";

const HEADING = "Older messages were removed to keep this conversation short. The latest of them, oldest first:";
/** One line of the digest, and how many it keeps: about 4,000 tokens at most, more in Chinese or Japanese. */
const LINE_MAX_BYTES = 400;
const MAX_LINES = 40;
/** The longest question a visitor can send is 4,000 characters of at most three bytes each. */
const REQUEST_MAX_BYTES = 12_288;

/**
 * What the dropped messages said, for the model to read in their place: what the visitor asked and what they were
 * answered, one bounded line each, the newest lines only. `previous` is the digest this one replaces. The question
 * being answered is kept whole when it was itself dropped.
 */
export function conversationDigest(dropped: readonly AgentMessage[], kept: readonly AgentMessage[], previous = ""): string {
  const lines = [...previous.split("\n"), ...dropped.flatMap(spokenLine)].map((line) => trustedText(line, LINE_MAX_BYTES));
  return [HEADING, ...lines.filter((line) => line !== "" && line !== HEADING).slice(-MAX_LINES), ...droppedRequest(dropped, kept)].join("\n");
}

function droppedRequest(dropped: readonly AgentMessage[], kept: readonly AgentMessage[]): string[] {
  const request = dropped.filter((message) => message.role === "user").at(-1);
  if (!request || kept.some((message) => message.role === "user")) return [];
  return [`The visitor is waiting for the answer to: ${trustedText(messageText(request), REQUEST_MAX_BYTES)}`];
}

function spokenLine(message: AgentMessage): string[] {
  if (message.role === "user") return [`Visitor: ${messageText(message)}`];
  const answer = answerText(message);
  return answer ? [`You: ${answer}`] : [];
}

/** What the visitor read as the answer: prose, what `respond` submitted, or the answer a call was closed with. */
function answerText(message: AgentMessage): string | undefined {
  if (message.role === "assistant") return message.content.some((part) => part.type === "toolCall") ? undefined : messageText(message);
  if (message.role !== "toolResult") return undefined;
  return message.toolName === "respond" && !message.isError ? messageText(message) : ChatResponseDataPart.safeParse(closurePayload(message.details)).data?.message;
}
