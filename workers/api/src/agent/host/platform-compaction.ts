import type { AgentHarness, AgentLane, AgentMessage, HookInvocation } from "@earendil-works/pi-agent-core";
import type { Context } from "@earendil-works/pi-agent-core/harness/context";
import type { PilgrimageToolContext } from "@animichi/agent/tools";
import { conversationDigest } from "./conversation-digest.ts";
import { PLATFORM_PROVIDER } from "./native-models.ts";

type Preparation = HookInvocation<"before_compaction">["preparation"];

/**
 * Compacts a platform-paid conversation without a model. Pi would send everything it drops to the model for a
 * summary: one request as large as the conversation, however far past the limit, inside the turn's 100 seconds,
 * and a failed one fails the turn and every later one. A member's own model keeps Pi's summary; which of the two
 * pays is read when the compaction comes, because one conversation can switch between them.
 */
export function installPlatformCompaction(harness: AgentHarness<PilgrimageToolContext>, lane: AgentLane) {
  harness.hooks.on("before_compaction", async ({ preparation }: HookInvocation<"before_compaction">, context: Context) => {
    if ((await lane.getModel(context))?.provider !== PLATFORM_PROVIDER) return undefined;
    const { dropped, kept } = splitMessages(preparation);
    return { compaction: { summary: conversationDigest(dropped, kept, preparation.previousSummary), tokensBefore: preparation.tokensBefore, retainedTail: kept } };
  });
}

/** Pi cuts between messages and never before a tool result, so when the newest results alone are more than it wants
 * to keep it finds no cut and drops nothing. The newest call and its results are then all that must stay. */
function splitMessages({ messagesToSummarize, turnPrefixMessages, retainedTail }: Preparation): { dropped: AgentMessage[]; kept: AgentMessage[] } {
  const dropped = [...messagesToSummarize, ...turnPrefixMessages];
  if (dropped.length > 0) return { dropped, kept: retainedTail };
  const cut = Math.max(0, retainedTail.map((message) => message.role).lastIndexOf("assistant"));
  return { dropped: retainedTail.slice(0, cut), kept: retainedTail.slice(cut) };
}
