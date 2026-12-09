import { createUIMessageStream, createUIMessageStreamResponse, type UIMessageChunk } from "ai";
import type { AgentLane, LaneSnapshot, WatchHandle } from "@earendil-works/pi-agent-core";
import type { Context } from "@earendil-works/pi-agent-core/harness/context";
import type { RunFailureReason } from "@animichi/contract/session-history-contract";
import type { SecretScrub } from "../egress/secret-scrub.ts";
import { endedStatus, eventChunks, finishChunks, snapshotChunks } from "./event-chunks.ts";
import { nativeFailureReason } from "./failure-reason.ts";
import { SAFE_FAILURE } from "./public-content.ts";
import { messageProjection } from "./message-chunks.ts";
import { operationView } from "./snapshot-view.ts";

type WriteChunk = (chunk: UIMessageChunk) => void;

/** Why the watched operation did not complete, when there is a reason the browser may read. */
export type FailureReasonReader = () => Promise<RunFailureReason | undefined>;

/** How long an ending waits for its reason: far above a healthy one-row read, and short enough that a stuck one
 * is not taken for a reply still in progress. Heartbeats keep the stream open meanwhile, so no other limit ends it. */
export const FAILURE_REASON_TIMEOUT_MS = 2_000;

const noRecordedReason: FailureReasonReader = () => Promise.resolve(undefined);

/** Where one view's chunks go, and the two ways it closes: with the operation's ending, or without one. */
interface ViewSink { write: WriteChunk; end: (status: string) => void; stop: () => void }

/** Validate against the native snapshot; a later terminal read must never truncate its queued live events. */
export async function watchNativeOperation(lane: AgentLane, operationId: string, context: Context) {
  const watch = await lane.watch(context);
  try {
    const snapshot = await snapshotOf(lane, watch.snapshot, operationId, context);
    if (!snapshot) { watch.unsubscribe(); return undefined; }
    watch.snapshot = snapshot;
    return watch;
  } catch (error) { watch.unsubscribe(); throw error; }
}

/** The snapshot to restore the operation from, or undefined when this branch does not hold the operation. */
async function snapshotOf(lane: AgentLane, snapshot: LaneSnapshot, operationId: string, context: Context): Promise<LaneSnapshot | undefined> {
  const { operation, result } = operationView(snapshot, operationId);
  const current = operation ?? result;
  if (current) return beganBeforeCompaction(snapshot, current.fromTipId) ? { ...snapshot, transcript: await visibleBranch(lane, snapshot, context) } : snapshot;
  const ended = await lane.getResult(operationId, context);
  if (!ended) return undefined;
  const transcript = await visibleBranch(lane, snapshot, context);
  if (ended.tipId && !transcript.some((entry) => entry.id === ended.tipId)) return undefined;
  return { ...snapshot, transcript, lastResult: ended };
}

/** A native context snapshot stops at the newest compaction; the branch up to the same tip is immutable and whole. */
async function visibleBranch(lane: AgentLane, { tipId }: LaneSnapshot, context: Context) {
  return tipId ? lane.findEntries({ start: tipId, order: "oldestFirst" }, context) : [];
}

function beganBeforeCompaction({ transcript }: LaneSnapshot, fromTipId: string | null): boolean {
  return transcript[0]?.type === "compaction" && !transcript.some((entry) => entry.id === fromTipId);
}

/** The only framing gap: comments keep silent streams alive; cancellation releases only this view. */
function observedBody(body: ReadableStream<Uint8Array>, release: () => void) {
  const reader = body.getReader();
  let timer: ReturnType<typeof setInterval> | undefined;
  const close = () => { clearInterval(timer); release(); };
  return new ReadableStream<Uint8Array>({
    start(controller) { timer = setInterval(() => { controller.enqueue(new TextEncoder().encode(": heartbeat\n\n")); }, 15_000); },
    async pull(controller) {
      try {
        const next = await reader.read();
        if (next.done) { close(); controller.close(); return; }
        controller.enqueue(next.value);
      } catch (error) { close(); controller.error(error); }
    },
    async cancel() { close(); await reader.cancel(); },
  });
}

function restoreMessages(snapshot: LaneSnapshot, operationId: string, project: ReturnType<typeof messageProjection>, write: WriteChunk) {
  const view = operationView(snapshot, operationId);
  for (const entry of view.entries) {
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;
    project.begin(entry.id);
    project.update(entry.message, true).forEach(write);
  }
  if (!view.operation?.streamingMessage) return;
  project.begin();
  project.update(view.operation.streamingMessage, false).forEach(write);
}

function watchInto(watch: WatchHandle<LaneSnapshot>, sessionId: string, operationId: string, scrub: SecretScrub, { write, end, stop }: ViewSink) {
  const project = messageProjection(scrub);
  write({ type: "start", messageId: operationId });
  write({ type: "start-step" });
  restoreMessages(watch.snapshot, operationId, project, write);
  snapshotChunks(watch.snapshot, sessionId, operationId, scrub).forEach(write);
  const ended = endedStatus(watch.snapshot, operationId);
  if (ended) { end(ended); return; }
  watch.start((event) => {
    if ("runId" in event && event.runId !== operationId) return;
    if (event.type === "message_start" && event.message.role === "assistant") project.begin();
    if (event.type === "message_update" || event.type === "message_end") project.update(event.message, event.type === "message_end").forEach(write);
    eventChunks(event, sessionId, scrub).forEach(write);
    if (event.type === "run_end") end(event.status);
    if (event.type === "fault") stop();
  });
}

/** The reason, unless it cannot be read in time: that must not cost the viewer the ending itself. The race stays
 * subscribed to a read that loses it, so a late answer or a late failure goes nowhere. */
async function reasonInTime(failureReason: FailureReasonReader): Promise<RunFailureReason | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => { resolve(undefined); }, FAILURE_REASON_TIMEOUT_MS);
  });
  try { return await Promise.race([failureReason(), expired]); }
  catch { return undefined; }
  finally { clearTimeout(timer); }
}

async function endingChunks(status: string, failureReason: FailureReasonReader): Promise<UIMessageChunk[]> {
  const ownReason = nativeFailureReason(status);
  return finishChunks(status, ownReason && (await reasonInTime(failureReason) ?? ownReason));
}

/** Native watch owns snapshot/live pairing. No application replay buffer or execution loop exists. */
export function nativeWatchResponse(watch: WatchHandle<LaneSnapshot>, sessionId: string, operationId: string, scrub: SecretScrub, failureReason = noRecordedReason) {
  let stop = () => { watch.unsubscribe(); };
  const stream = createUIMessageStream({ onError: () => SAFE_FAILURE, execute: ({ writer }) => new Promise<void>((resolve) => {
    stop = () => { watch.unsubscribe(); resolve(); };
    const write: WriteChunk = (chunk) => { writer.write(chunk); };
    const end = (status: string) => {
      watch.unsubscribe(); // Nothing may follow the ending while its reason is read.
      void endingChunks(status, failureReason).then((chunks) => { chunks.forEach(write); }).finally(stop);
    };
    watchInto(watch, sessionId, operationId, scrub, { write, end, stop });
  }) });
  const response = createUIMessageStreamResponse({ stream, headers: { "x-session-id": sessionId, "x-operation-id": operationId,
    "access-control-expose-headers": "x-session-id, x-operation-id", "cache-control": "no-store" } });
  if (!response.body) throw new Error("The native UI message stream has no body");
  const body = response.body as ReadableStream<Uint8Array>;
  return new Response(observedBody(body, () => { stop(); }), { status: response.status, headers: response.headers });
}
