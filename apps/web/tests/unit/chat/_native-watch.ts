import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { respond } from "../../../../../packages/agent/src/tools";
import { fixture, harnessFor } from "../../../../../packages/agent/test/native-tool-fixture";
import { nativeWatchResponse } from "../../../../../workers/api/src/agent/views/watch-response";
import type { FailureReasonReader } from "../../../../../workers/api/src/agent/views/watch-response";
import { SecretScrub } from "../../../../../workers/api/src/agent/egress/secret-scrub";

export async function preparedNativeWatch(message = "Native recovered answer", sessionId = "session-native") {
  const resources = await fixture(() => Promise.reject(new Error("No catalog call expected")));
  const answer = fauxAssistantMessage(fauxToolCall("respond", { kind: "greeting", message }), { stopReason: "toolUse" });
  const { harness } = await harnessFor(resources.toolContext, [answer], [respond]);
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  await lane.accept({ kind: "prompt", prompt: "Hello", operationId: "op-native" }, BACKGROUND_CONTEXT);
  const response = async (failureReason?: FailureReasonReader) => nativeWatchResponse(await lane.watch(BACKGROUND_CONTEXT), sessionId, "op-native", new SecretScrub(), failureReason);
  return { lane, drive: () => lane.drive({ operationId: "op-native" }, BACKGROUND_CONTEXT), response, close: () => harness.close(BACKGROUND_CONTEXT) };
}

export async function completedNativeWatch(message?: string, sessionId?: string) {
  const native = await preparedNativeWatch(message, sessionId);
  await native.drive();
  return native;
}

/** A turn the host cut off before it answered, which ends the way the business record says it did. */
export async function abortedNativeWatch(failureReason: FailureReasonReader) {
  const native = await preparedNativeWatch();
  await native.lane.requestAbort("op-native", BACKGROUND_CONTEXT);
  await native.drive();
  return { ...native, response: () => native.response(failureReason) };
}
