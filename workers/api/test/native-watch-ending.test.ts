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
// complete names its recorded reason when there is a public one, both to the
// viewer who was there and to the one who comes back.

const OPERATION = "op-ending";

async function acceptedTurn(t: TestContext) {
  const resources = await fixture(() => Promise.reject(new Error("No catalog request")));
  const { harness } = await harnessFor(resources.toolContext, [fauxAssistantMessage("Committed answer")], []);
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

void test("a turn with no public reason keeps the generic failure", async (t) => {
  const turn = await abortedTurn(t);
  await turn.finish();
  assert.deepEqual(errorTexts(await turn.view(() => Promise.resolve(undefined))), [SAFE_FAILURE]);
});

void test("a reason that cannot be read still ends the turn", async (t) => {
  const turn = await abortedTurn(t);
  await turn.finish();
  const wire = await turn.view(() => Promise.reject(new Error("Business database unavailable")));
  assert.deepEqual(errorTexts(wire), [SAFE_FAILURE]);
  assert.match(wire, /"type":"finish","finishReason":"error"/);
  assert.doesNotMatch(wire, /unavailable/);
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
  assert.deepEqual(errorTexts(await wire), [SAFE_FAILURE]);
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
  assert.deepEqual(errorTexts(await wire), [SAFE_FAILURE]);
});

void test("a read that fails after the limit surfaces nowhere", { timeout: 10_000 }, async (t) => {
  const { wire, answer } = await endingOnHold(t);
  t.mock.timers.tick(FAILURE_REASON_TIMEOUT_MS);
  assert.deepEqual(errorTexts(await wire), [SAFE_FAILURE]);
  answer.reject(new Error("Connection terminated"));
  // Node reports an unhandled rejection before the next macrotask, and fails this test on one.
  await setImmediate();
});
