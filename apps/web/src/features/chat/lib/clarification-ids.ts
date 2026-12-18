import type { ChatDataPart } from "@animichi/contract";
import type { ChatUIMessage } from "../use-chat-session";

/** The clarification id one envelope offers, when it carries a clarify card.
 * The envelope is contract-validated at the stream boundary, so the only
 * question left is whether this is a clarify offer with a revision. */
export function clarifyIdOf(data: ChatDataPart): number | undefined {
  return data.intent === "clarify" ? data.data?.clarification_id : undefined;
}

/** The newest clarification id THIS page's own posts produced: the last
 * clarify offer riding an assistant message whose id is one of the page's own
 * operations. One session holds at most one open clarification, so this id —
 * once confirmed on screen — is the newest verdict the page itself witnessed,
 * newer than anything a snapshot read before the post could know. */
function clarifyIdsIn(message: ChatUIMessage): readonly number[] {
  return message.parts.flatMap((part) => {
    const id = part.type === "data-response" ? clarifyIdOf(part.data) : undefined;
    return id === undefined ? [] : [id];
  });
}

/** The newest own clarification offer, with the operation that produced it:
 * the pair a publish needs so a late response's coverage can be judged
 * against the transcript itself, not just the id. */
export function latestOwnClarification(messages: readonly ChatUIMessage[], isOwnOperation: (operationId: string) => boolean): { readonly clarificationId: number; readonly operationId: string } | undefined {
  let latest: { readonly clarificationId: number; readonly operationId: string } | undefined;
  for (const message of messages) {
    if (message.role !== "assistant" || !isOwnOperation(message.id)) continue;
    for (const id of clarifyIdsIn(message)) latest = { clarificationId: id, operationId: message.id };
  }
  return latest;
}
