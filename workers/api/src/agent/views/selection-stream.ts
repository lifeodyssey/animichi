import { createUIMessageStream, createUIMessageStreamResponse } from "ai";
import { serverStepOrigin } from "@animichi/contract/agent-step-origin";
import type { SelectionResult } from "@animichi/agent/selection";
import { SecretScrub } from "../egress/secret-scrub.ts";
import { publicValue, responseChunks } from "./public-content.ts";

/** The settled selection's deterministic stream: no model round, just the
 * commitment's own tool frames and structured answer. `start.messageId` is the
 * entry id — the transcript row publishes the same identity as `entry_id`, so a
 * client merging both projections sees ONE selection. */
export function selectionStream(entryId: string, result: SelectionResult, sessionId: string): Response {
  const scrub = new SecretScrub();
  return createUIMessageStreamResponse({ headers: { "x-session-id": sessionId, "cache-control": "no-store" }, stream: createUIMessageStream({ execute: ({ writer }) => {
    writer.write({ type: "start", messageId: entryId });
    writer.write({ type: "start-step" });
    writer.write({ type: "tool-input-start", toolCallId: entryId, toolName: result.step, ...serverStepOrigin() });
    writer.write({ type: "tool-input-available", toolCallId: entryId, toolName: result.step, input: publicValue(result.request, scrub), ...serverStepOrigin() });
    writer.write({ type: "tool-output-available", toolCallId: entryId, output: { status: result.status } });
    for (const chunk of responseChunks(result.response, sessionId, scrub)) writer.write(chunk);
    writer.write({ type: "finish-step" });
    writer.write({ type: "finish", finishReason: "stop" });
  } }) });
}
