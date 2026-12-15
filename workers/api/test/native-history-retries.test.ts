import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { MemorySessionRepo, type Session } from "@earendil-works/pi-agent-core/harness/session";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import { createPilgrimageHarness } from "@animichi/agent/harness";
import { createCatalogClient } from "@animichi/agent/tools";
import { REDACTED } from "../src/agent/egress/secret-scrub.ts";
import { readHistoryStorage } from "../src/agent/views/history.ts";

// SUT: what a saved conversation shows of a question asked again after it
// failed. The failed asking is the retry's own, so only the last one shows.

const QUESTION = "Where is it set?", OTHER = "Who made it?";
const respond = (message: string) => fauxAssistantMessage(fauxToolCall("respond", { kind: "qa", message }), { stopReason: "toolUse" });
const failure = fauxAssistantMessage([], { stopReason: "error", errorMessage: "the model went away" });
/** A run that says something and calls a tool; the response after it decides how the run ends. */
const lookup = fauxAssistantMessage([fauxText("Looking it up"), fauxToolCall("plan_route", { search_result_ref: "result-ref-7f3a" }, { id: "call-plan" })], { stopReason: "toolUse" });

async function openSession(): Promise<Session> {
  return new MemorySessionRepo({ now: () => 0 }).create({ id: "history-retries" }, context);
}

/** A lane answering with these responses, in order, on the session given. */
async function lane(t: TestContext, responses: FauxResponseStep[], session: Session) {
  const provider = fauxProvider(), models = createModels();
  provider.setResponses(responses);
  models.setProvider(provider.provider);
  const { harness } = await createPilgrimageHarness({ session, models, model: provider.getModel(), toolContext: { session, branch: "main", locale: "en",
    catalog: createCatalogClient(() => Promise.resolve(Response.json({ outcome: "not_found", reason: "anime_not_found" }))),
    assertAuthorized: () => Promise.resolve(), reserveToolUsage: () => Promise.resolve() } }, context);
  t.after(() => harness.close(context));
  return { session, lane: await harness.lane("main", context) };
}

/** A lane answering with these responses, in order, on a new session. */
async function newLane(t: TestContext, responses: FauxResponseStep[]) {
  return lane(t, responses, await openSession());
}

/** A conversation whose questions have all ended, answered or not. */
async function conversation(t: TestContext, questions: readonly string[], responses: FauxResponseStep[]): Promise<Session> {
  const saved = await newLane(t, responses);
  for (const question of questions) await saved.lane.prompt(question, undefined, context);
  return saved.session;
}

type HistoryRead = Awaited<ReturnType<typeof readHistoryStorage>>;

async function readPage(session: Session, offset: number, limit: number): Promise<HistoryRead> {
  return readHistoryStorage(session, { offset, limit }, context);
}

function rowsOf(page: HistoryRead): string[] {
  return page.messages.map((message) => `${message.role}: ${message.content}`);
}

function stepsOf(page: HistoryRead): string[] {
  assert.ok(page.steps);
  return page.steps.map((step) => step.tool_name);
}

async function retryWhileRunning(t: TestContext) {
  const reached = Promise.withResolvers<boolean>(), release = Promise.withResolvers<boolean>();
  const step = async () => { reached.resolve(true); await release.promise; return respond("It is set in Uji."); };
  const { session, lane: asking } = await newLane(t, [failure, step]);
  await asking.prompt(QUESTION, undefined, context);
  const running = asking.prompt(QUESTION, undefined, context);
  await reached.promise;
  return { session, running, release };
}

async function stopWhileRunning(t: TestContext) {
  const reached = Promise.withResolvers<boolean>(), release = Promise.withResolvers<boolean>();
  const step = async () => { reached.resolve(true); await release.promise; return lookup; };
  const { session, lane: asking } = await newLane(t, [step, respond("It is set in Uji.")]);
  const stopped = asking.prompt(QUESTION, undefined, context);
  await reached.promise;
  return { session, asking, stopped, release };
}

void test("a question asked again after it failed shows once, with its answer", async (t) => {
  const session = await conversation(t, [QUESTION, QUESTION, QUESTION], [failure, lookup, failure, respond("It is set in Uji.")]);
  assert.deepEqual(rowsOf(await readPage(session, 0, 100)), [`user: ${QUESTION}`, "assistant: It is set in Uji."]);
});

void test("a question that failed after saying something shows once, with the answer it was asked again for", async (t) => {
  const session = await conversation(t, [QUESTION, QUESTION], [lookup, failure, respond("It is set in Uji.")]);
  assert.deepEqual(rowsOf(await readPage(session, 0, 100)), [`user: ${QUESTION}`, "assistant: It is set in Uji."]);
});

void test("a failed question followed by words from outside its run, then asked again, shows both times", async (t) => {
  const first = await newLane(t, [failure]);
  await first.lane.prompt(QUESTION, undefined, context);
  const branch = await first.session.branch("main", context);
  assert.ok(branch);
  await branch.appendMessage(fauxAssistantMessage("The catalog is back."), context);
  await (await lane(t, [respond("It is set in Uji.")], first.session)).lane.prompt(QUESTION, undefined, context);
  assert.deepEqual(rowsOf(await readPage(first.session, 0, 100)), [`user: ${QUESTION}`, "assistant: The catalog is back.", `user: ${QUESTION}`, "assistant: It is set in Uji."]);
});

void test("a question asked twice and answered both times shows twice", async (t) => {
  const session = await conversation(t, [QUESTION, QUESTION], [respond("In Uji."), respond("Still in Uji.")]);
  assert.deepEqual(rowsOf(await readPage(session, 0, 100)), [`user: ${QUESTION}`, "assistant: In Uji.", `user: ${QUESTION}`, "assistant: Still in Uji."]);
});

void test("a question that ended without a word, asked again, shows both times", async (t) => {
  const session = await conversation(t, [QUESTION, QUESTION], [fauxAssistantMessage(""), respond("It is set in Uji.")]);
  assert.deepEqual(rowsOf(await readPage(session, 0, 100)), [`user: ${QUESTION}`, `user: ${QUESTION}`, "assistant: It is set in Uji."]);
});

void test("a question asked again shows while it runs", async (t) => {
  const { session, running, release } = await retryWhileRunning(t);
  const { messages, run } = await readHistoryStorage(session, { offset: 0, limit: 100 }, context);
  assert.ok(run);
  release.resolve(true);
  await running;
  assert.deepEqual(messages.map((message) => [message.content, message.operation_id]), [[QUESTION, run.run_id]]);
});

void test("a question that failed every time it was asked shows once", async (t) => {
  const session = await conversation(t, [QUESTION, QUESTION, QUESTION], [failure, failure, failure]);
  const { messages, run } = await readHistoryStorage(session, { offset: 0, limit: 100 }, context);
  assert.ok(run);
  assert.deepEqual(messages.map((message) => [message.content, message.operation_id]), [[QUESTION, run.run_id]]);
});

void test("a failed question asked again after something else shows both times", async (t) => {
  const session = await conversation(t, [QUESTION, OTHER, QUESTION], [failure, respond("Kyoto Animation."), respond("It is set in Uji.")]);
  assert.deepEqual(rowsOf(await readPage(session, 0, 100)), [`user: ${QUESTION}`, `user: ${OTHER}`, "assistant: Kyoto Animation.", `user: ${QUESTION}`, "assistant: It is set in Uji."]);
});

void test("a failed question followed by a different one shows both", async (t) => {
  const session = await conversation(t, [QUESTION, OTHER], [failure, respond("Kyoto Animation.")]);
  assert.deepEqual(rowsOf(await readPage(session, 0, 100)), [`user: ${QUESTION}`, `user: ${OTHER}`, "assistant: Kyoto Animation."]);
});

const PAGED_ROWS = [`user: ${QUESTION}`, "assistant: It is set in Uji.", `user: ${OTHER}`, "assistant: Kyoto Animation."];
const PAGED_STEPS = ["respond", "respond"];

function pagedRetryTest(limit: number, offsets: readonly number[], title: string): void {
  void test(title, async (t) => {
    const session = await conversation(t, [QUESTION, QUESTION, OTHER], [lookup, failure, respond("It is set in Uji."), respond("Kyoto Animation.")]);
    const pages = await Promise.all(offsets.map((offset) => readPage(session, offset, limit)));
    assert.deepEqual({ rows: pages.flatMap(rowsOf), steps: pages.flatMap(stepsOf) }, { rows: PAGED_ROWS, steps: PAGED_STEPS });
    assert.deepEqual(pages.map((page) => page.next_offset), [...offsets.slice(1), null]);
  });
}

pagedRetryTest(1, [0, 1, 2, 3], "a retried question read 1 at a time misses and repeats nothing, steps included");
pagedRetryTest(2, [0, 2], "a retried question read 2 at a time misses and repeats nothing, steps included");
pagedRetryTest(3, [0, 3], "a retried question read 3 at a time misses and repeats nothing, steps included");
pagedRetryTest(100, [0], "a retried question read 100 at a time misses and repeats nothing, steps included");

void test("a failed question and a different one that redacts to the same text both show", async (t) => {
  const first = "Find anime songs in key: C minor", second = "Find anime songs in key: D minor";
  const session = await conversation(t, [first, second], [failure, respond("It is set in Uji.")]);
  const redacted = `Find anime songs in key: ${REDACTED} minor`;
  assert.deepEqual(rowsOf(await readPage(session, 0, 100)), [`user: ${redacted}`, `user: ${redacted}`, "assistant: It is set in Uji."]);
});

void test("a later question retried after it failed leaves its failed run's steps off the first page", async (t) => {
  const session = await conversation(t, [OTHER, QUESTION, QUESTION], [respond("Kyoto Animation."), lookup, failure, respond("It is set in Uji.")]);
  const first = await readHistoryStorage(session, { offset: 0, limit: 2 }, context);
  assert.deepEqual(first.messages.map((message) => message.content), [OTHER, "Kyoto Animation."]);
  const steps = first.steps;
  const firstMessage = first.messages[0];
  assert.ok(steps);
  assert.ok(firstMessage);
  assert.deepEqual(steps.map((step) => [step.tool_name, step.run_id]), [["respond", firstMessage.operation_id]]);
});

void test("a question stopped while it ran, asked again, shows once", async (t) => {
  const { session, asking, stopped, release } = await stopWhileRunning(t);
  const { run } = await readHistoryStorage(session, { offset: 0, limit: 100 }, context);
  assert.ok(run);
  await asking.requestAbort(run.run_id, context);
  release.resolve(true);
  await stopped;
  await asking.prompt(QUESTION, undefined, context);
  assert.deepEqual(rowsOf(await readPage(session, 0, 100)), [`user: ${QUESTION}`, "assistant: It is set in Uji."]);
});

void test("a failed question retried with its displayed scrubbed text folds into one row", async (t) => {
  const secretQuestion = "Find anime songs in key: C minor";
  const redacted = `Find anime songs in key: ${REDACTED} minor`;
  const session = await conversation(t, [secretQuestion, redacted], [failure, respond("It is set in Uji.")]);
  assert.deepEqual(rowsOf(await readPage(session, 0, 100)), [`user: ${redacted}`, "assistant: It is set in Uji."]);
});
