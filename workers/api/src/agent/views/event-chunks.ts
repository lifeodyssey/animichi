import { sanitizePersistedOriginUrls } from "@animichi/contract/anitabi-display";
import { ExecutionWitness } from "@animichi/agent/execution-witness";
import type { RunFailureReason } from "@animichi/contract/session-history-contract";
import type { Entry } from "@earendil-works/pi-agent-core/harness/session";
import { operationView } from "./snapshot-view.ts";
import type { AgentMessage, HarnessEvent, LaneSnapshot } from "@earendil-works/pi-agent-core";
import type { UIMessageChunk } from "ai";
import type { SecretScrub } from "../egress/secret-scrub.ts";
import { closurePayload, publicValue, responseChunks, SAFE_FAILURE } from "./public-content.ts";
export function toolInput(toolCallId: string, toolName: string, args: unknown, scrub: SecretScrub): UIMessageChunk[] {
  if (toolName === "respond") return [];
  return [{ type: "tool-input-start", toolCallId, toolName }, { type: "tool-input-available", toolCallId, toolName, input: publicValue(args, scrub) }];
}
export function eventChunks(event: HarnessEvent, sessionId: string, scrub: SecretScrub): UIMessageChunk[] {
  if (event.type === "tool_start") return toolInput(event.toolCallId, event.toolName, event.args, scrub);
  if (event.type === "tool_end") return toolBadge(event.toolCallId, event.toolName, event.result.details, event.isError, scrub);
  if (event.type === "message_end") return committedAnswer(event.message, sessionId, scrub);
  if (event.type === "fault") return [{ type: "error", errorText: SAFE_FAILURE }];
  if (event.type === "usage") return [{ type: "data-usage", transient: true, data: { input: event.totals.input, output: event.totals.output, totalTokens: event.totals.totalTokens, cost: event.totals.cost.total } }];
  return [];
}
/** The closing call shows both its own badge and the server answer. */
function toolOutput(id: string, name: string, details: unknown, isError: boolean, sessionId: string, scrub: SecretScrub): UIMessageChunk[] {
  return [...toolBadge(id, name, details, isError, scrub), ...toolAnswer(name, details, isError, sessionId, scrub)];
}
function toolBadge(id: string, name: string, details: unknown, isError: boolean, scrub: SecretScrub): UIMessageChunk[] {
  if (name === "respond") return [];
  return isError ? [{ type: "tool-output-error", toolCallId: id, errorText: SAFE_FAILURE }] : [{ type: "tool-output-available", toolCallId: id, output: publicValue(sanitizePersistedOriginUrls(details), scrub) }];
}
/** Every answer reuses the fixed "response" id, so the client merges repeats and the newest one wins. */
function toolAnswer(name: string, details: unknown, isError: boolean, sessionId: string, scrub: SecretScrub): UIMessageChunk[] {
  return name === "respond" && !isError ? responseChunks(details, sessionId, scrub) : closureChunks(details, sessionId, scrub);
}
/** Calls in a batch finish in any order but commit in the order the model made them. An answer waits
 * its turn to commit, so the newest one here is the newest one a reload reads back. */
function committedAnswer(message: AgentMessage, sessionId: string, scrub: SecretScrub): UIMessageChunk[] {
  return message.role === "toolResult" ? toolAnswer(message.toolName, message.details, message.isError, sessionId, scrub) : [];
}
function closureChunks(details: unknown, sessionId: string, scrub: SecretScrub): UIMessageChunk[] {
  const closure = closurePayload(details);
  return closure ? responseChunks(closure, sessionId, scrub) : [];
}
function committedTool(entry: Entry, sessionId: string, scrub: SecretScrub): UIMessageChunk[] {
  if (entry.type !== "message" || entry.message.role !== "toolResult") return [];
  const { toolCallId, toolName, isError } = entry.message;
  const details: unknown = entry.message.details;
  const witness = ExecutionWitness.safeParse(details && typeof details === "object" ? Reflect.get(details, "execution") : undefined);
  const input = witness.success && witness.data.toolCallId === toolCallId ? toolInput(toolCallId, toolName, witness.data.args, scrub) : [];
  return [...input, ...toolOutput(toolCallId, toolName, details, isError, sessionId, scrub)];
}
/** A failed ending's error text is the generic sentence or one published reason, never an internal detail. */
export function finishChunks(status: string, reason?: RunFailureReason): UIMessageChunk[] {
  const failure: UIMessageChunk[] = status === "completed" ? [] : [{ type: "error", errorText: reason ?? SAFE_FAILURE }];
  return [...failure, { type: "finish-step" }, { type: "finish", finishReason: status === "completed" ? "stop" : "error" }];
}
/** Restore only the requested operation; a newer turn must never stand in for its answer. */
export function snapshotChunks(snapshot: LaneSnapshot, sessionId: string, operationId: string, scrub: SecretScrub): UIMessageChunk[] {
  const { operation, entries } = operationView(snapshot, operationId);
  const chunks = entries.flatMap((entry) => committedTool(entry, sessionId, scrub));
  for (const tool of operation?.runningTools ?? []) {
    chunks.push(...toolInput(tool.toolCallId, tool.toolName, tool.args, scrub));
    if (tool.status === "settled") chunks.push(...toolOutput(tool.toolCallId, tool.toolName, tool.result.details, tool.isError, sessionId, scrub));
  }
  return chunks;
}

/** How the snapshot says this operation ended, if it has; one the snapshot does not hold is shown as a failure, and is no ending. */
export function endedStatus(snapshot: LaneSnapshot, operationId: string): string | undefined {
  const { operation, result } = operationView(snapshot, operationId);
  return result?.status ?? (operation ? undefined : "unheld");
}
