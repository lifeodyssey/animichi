import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { fixture, harnessFor } from "../../../packages/agent/test/native-tool-fixture.ts";
import { SecretScrub } from "../src/agent/egress/secret-scrub.ts";
import { SAFE_FAILURE } from "../src/agent/views/public-content.ts";
import { FAILURE_REASON_TIMEOUT_MS, nativeWatchResponse, type FailureReasonReader } from "../src/agent/views/watch-response.ts";

// SUT: how the native watch ends a turn on the wire. A turn that did not
// complete names one reason of the published vocabulary, both to the viewer who
// was there and to the one who comes back. Nothing that may still be running
// uses that vocabulary: the page sends a question again on the strength of it.

const OPERATION = "op-ending";

async function acceptedTurn(t: TestContext, answers = [fauxAssistantMessage("Committed answer")]) {
  const resources = await fixture(() => Promise.reject(new Error("No catalog request")));
  const { harness } = await harnessFor(resources.toolContext, answers, []);
  t.after(() => harness.close(context));
  const lane = await harness.lane("main", context);
  assert.equal((await lane.accept({ kind: "prompt", prompt: "Hello", operationId: OPERATION }, context)).ok, true);
  const view = async (reason: FailureReasonReader) =>
    nativeWatchResponse(await lane.watch(context), "session", OPERATION, new SecretScrub(), reason).text();
  return { lane, view };
}

async function abortedTurn(t: TestContext) {
  const turn = await acceptedTurn(t);
  assert.equal((await turn.lane.requestAbort(OPERATION, context)).ok, true);
  return { ...turn, finish: () => turn.lane.drive({ operationId: OPERATION }, context) };
}

/** An ended turn whose reason is being read on a stopped clock; `answer` settles that read. */
async function endingOnHold(t: TestContext) {
  const turn = await abortedTurn(t);
  await turn.finish();
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const asked = Promise.withResolvers<undefined>();
  const answer = Promise.withResolvers<"deadline_exceeded">();
  const wire = turn.view(() => { asked.resolve(undefined); return answer.promise; });
  await asked.promise;
  return { wire, answer };
}

function errorTexts(wire: string): string[] {
  const chunks = wire.split("\n").filter((line) => line.startsWith("data: {")).map((line) => JSON.parse(line.slice(6)) as { type: string; errorText?: string });
  return chunks.flatMap((chunk) => chunk.type === "error" && chunk.errorText ? [chunk.errorText] : []);
}

void test("a viewer present at the deadline reads the recorded reason", async (t) => {
  const turn = await abortedTurn(t);
  const live = turn.view(() => Promise.resolve("deadline_exceeded"));
  await turn.finish();
  const wire = await live;
  assert.deepEqual(errorTexts(wire), ["deadline_exceeded"]);
  assert.match(wire, /"type":"finish","finishReason":"error"/);
});

void test("a viewer who returns after the deadline reads the same reason", async (t) => {
  const turn = await abortedTurn(t);
  await turn.finish();
  assert.deepEqual(errorTexts(await turn.view(() => Promise.resolve("deadline_exceeded"))), ["deadline_exceeded"]);
});

void test("a cut-off turn with no recorded reason still says that it ended", async (t) => {
  const turn = await abortedTurn(t);
  await turn.finish();
  assert.deepEqual(errorTexts(await turn.view(() => Promise.resolve(undefined))), ["cancelled"]);
});

void test("a turn that failed by itself says so", async (t) => {
  const turn = await acceptedTurn(t, [fauxAssistantMessage("", { stopReason: "error", errorMessage: "400 invalid request" })]);
  await turn.lane.drive({ operationId: OPERATION }, context);
  assert.deepEqual(errorTexts(await turn.view(() => Promise.resolve(undefined))), ["internal_error"]);
});

void test("a reason that cannot be read still ends the turn", async (t) => {
  const turn = await abortedTurn(t);
  await turn.finish();
  const wire = await turn.view(() => Promise.reject(new Error("Business database unavailable")));
  assert.deepEqual(errorTexts(wire), ["cancelled"]);
  assert.match(wire, /"type":"finish","finishReason":"error"/);
  assert.doesNotMatch(wire, /unavailable/);
});

void test("a fault says nothing about how the turn ends, because the host takes it up again", async (t) => {
  const turn = await acceptedTurn(t);
  const watch = await turn.lane.watch(context);
  t.mock.method(watch, "start", (listener: Parameters<typeof watch.start>[0]) => { void listener({ type: "fault", code: "storage", message: "connection lost" }, context); });
  const wire = await nativeWatchResponse(watch, "session", OPERATION, new SecretScrub(), () => Promise.resolve("deadline_exceeded")).text();
  assert.deepEqual(errorTexts(wire), [SAFE_FAILURE]);
});

void test("an operation the snapshot does not hold is not said to have ended", async (t) => {
  const turn = await acceptedTurn(t);
  const wire = await nativeWatchResponse(await turn.lane.watch(context), "session", "op-unknown", new SecretScrub(), () => Promise.resolve("deadline_exceeded")).text();
  assert.deepEqual(errorTexts(wire), [SAFE_FAILURE]);
});

void test("a completed turn asks for no reason", async (t) => {
  const turn = await acceptedTurn(t);
  await turn.lane.drive({ operationId: OPERATION }, context);
  const reason = t.mock.fn<FailureReasonReader>(() => Promise.resolve("deadline_exceeded"));
  assert.deepEqual(errorTexts(await turn.view(reason)), []);
  assert.equal(reason.mock.callCount(), 0);
});

void test("the watch is released before the reason is read, so nothing can follow the ending", async (t) => {
  const turn = await abortedTurn(t);
  const watch = await turn.lane.watch(context);
  const release = t.mock.method(watch, "unsubscribe");
  const releasedFirst = Promise.withResolvers<boolean>();
  const live = nativeWatchResponse(watch, "session", OPERATION, new SecretScrub(), () => {
    releasedFirst.resolve(release.mock.callCount() > 0);
    return Promise.resolve("deadline_exceeded");
  }).text();
  await turn.finish();
  await live;
  assert.equal(await releasedFirst.promise, true);
});

void test("a reason that never comes ends the turn at the limit", { timeout: 10_000 }, async (t) => {
  const { wire } = await endingOnHold(t);
  t.mock.timers.tick(FAILURE_REASON_TIMEOUT_MS);
  assert.deepEqual(errorTexts(await wire), ["cancelled"]);
  assert.match(await wire, /"type":"finish","finishReason":"error"/);
});

void test("a slow reason inside the limit is still told", { timeout: 10_000 }, async (t) => {
  const { wire, answer } = await endingOnHold(t);
  t.mock.timers.tick(FAILURE_REASON_TIMEOUT_MS - 1);
  answer.resolve("deadline_exceeded");
  assert.deepEqual(errorTexts(await wire), ["deadline_exceeded"]);
});

void test("a reason that comes after the limit changes nothing", { timeout: 10_000 }, async (t) => {
  const { wire, answer } = await endingOnHold(t);
  t.mock.timers.tick(FAILURE_REASON_TIMEOUT_MS);
  answer.resolve("deadline_exceeded");
  assert.deepEqual(errorTexts(await wire), ["cancelled"]);
});

void test("a read that fails after the limit surfaces nowhere", { timeout: 10_000 }, async (t) => {
  const { wire, answer } = await endingOnHold(t);
  t.mock.timers.tick(FAILURE_REASON_TIMEOUT_MS);
  assert.deepEqual(errorTexts(await wire), ["cancelled"]);
  answer.reject(new Error("Connection terminated"));
  // Node reports an unhandled rejection before the next macrotask, and fails this test on one.
  await setImmediate();
});
