import { trustedText } from "@animichi/agent";
import { ChatResponseDataPart } from "@animichi/contract";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { closurePayload, messageText } from "../views/public-content.ts";

const HEADING = "Older messages were removed to keep this conversation short. The latest of them, oldest first:";
const WAITING = "The visitor is waiting for the answer to: ";
/** One line of the digest, and how many it keeps: about 4,000 tokens at most, more in Chinese or Japanese. */
const LINE_MAX_BYTES = 400;
const MAX_LINES = 40;
/** The longest question a visitor can send is 4,000 characters of at most three bytes each. */
const REQUEST_MAX_BYTES = 12_288;

/**
 * What the dropped messages said, for the model to read in their place: what the visitor asked and what they were
 * answered, one bounded line each, the newest lines only. `previous` is the digest this one replaces. The question
 * being answered is kept whole when it was itself dropped. Empty when nothing was said.
 */
export function conversationDigest(dropped: readonly AgentMessage[], kept: readonly AgentMessage[], previous = ""): string {
  const before = previous.split("\n").filter((line) => line !== HEADING);
  const said = [...before.filter((line) => !line.startsWith(WAITING)), ...dropped.flatMap(spokenLine)]
    .map((line) => trustedText(line, LINE_MAX_BYTES)).filter((line) => line !== "").slice(-MAX_LINES);
  const lines = [...said, ...waitingLine(dropped, kept, before)];
  return lines.length > 0 ? [HEADING, ...lines].join("\n") : "";
}

/** The question being answered, unless the kept messages have it or its answer. When no question was dropped either,
 * this is the same turn compacted again, and the question is the one the digest before it was keeping. */
function waitingLine(dropped: readonly AgentMessage[], kept: readonly AgentMessage[], before: readonly string[]): string[] {
  if (kept.some((message) => message.role === "user") || kept.slice(-1).some(answerText)) return [];
  const asked = dropped.filter((message) => message.role === "user").slice(-1);
  return asked.length > 0 ? asked.map((message) => WAITING + trustedText(messageText(message), REQUEST_MAX_BYTES)) : before.filter((line) => line.startsWith(WAITING));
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
