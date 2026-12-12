import assert from "node:assert/strict";
import test from "node:test";
import { getOrThrow } from "@earendil-works/pi-agent-core";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseFactory, type FauxResponseStep } from "@earendil-works/pi-ai";
import { createPilgrimageHarness } from "@animichi/agent/harness";
import { fixture } from "../../../packages/agent/test/native-tool-fixture.ts";
import { readHistoryStorage } from "../src/agent/views/history.ts";
import { nativeWatchResponse } from "../src/agent/views/watch-response.ts";
import { SecretScrub } from "../src/agent/egress/secret-scrub.ts";

const POINT = { id: "point-1", name: "Station", bangumi_id: "123", screenshot_url: "", latitude: 35, longitude: 139 };
const partialSearch = () => Promise.resolve(Response.json({ rows: [POINT], synced_at: "2026-09-10", partial: true }));
const searchCall = (id: string) => fauxToolCall("search_bangumi", { bangumi_id: "123" }, { id });
const occurrences = (wire: string, pattern: RegExp) => wire.match(new RegExp(pattern.source, "g"))?.length ?? 0;
/** One fresh batch, one all-repeat batch (the tolerated retry), one final all-repeat batch that closes the turn. */
const spinScript = () => [
  fauxAssistantMessage([searchCall("first")], { stopReason: "toolUse" }),
  fauxAssistantMessage([searchCall("repeat-a"), searchCall("repeat-b")], { stopReason: "toolUse" }),
  fauxAssistantMessage([searchCall("repeat-c")], { stopReason: "toolUse" }),
];

void test("a closed partial turn streams the closing answer and honest badges for every repeat", async () => {
  const resources = await fixture(partialSearch);
  const provider = fauxProvider();
  provider.setResponses(spinScript());
  const models = createModels(); models.setProvider(provider.provider);
  const { harness } = await createPilgrimageHarness({ session: resources.session, toolContext: resources.toolContext, models, model: provider.getModel() }, context);
  const lane = await harness.lane("main", context);
  await lane.accept({ kind: "prompt", prompt: "Spin", operationId: "closure" }, context);
  const body = nativeWatchResponse(await lane.watch(context), "closure-session", "closure", new SecretScrub()).text();
  await lane.drive({ operationId: "closure" }, context);
  const wire = await body;
  assert.equal(occurrences(wire, /still syncing/), 1);
  assert.match(wire, /"intent":"search_bangumi"/);
  assert.match(wire, /"toolCallId":"repeat-a","output":/);
  assert.match(wire, /"toolCallId":"repeat-c","output":/);
  assert.match(wire, /"finishReason":"stop"/);
  const replay = await nativeWatchResponse(await lane.watch(context), "closure-session", "closure", new SecretScrub()).text();
  assert.equal(occurrences(replay, /still syncing/), 1);
  assert.match(replay, /"toolCallId":"repeat-c","output":/);
  await harness.close(context);
});

void test("native history shows the closing answer once, however many repeats closed the turn", async () => {
  const resources = await fixture(partialSearch);
  const provider = fauxProvider();
  provider.setResponses(spinScript());
  const models = createModels(); models.setProvider(provider.provider);
  const { harness } = await createPilgrimageHarness({ session: resources.session, toolContext: resources.toolContext, models, model: provider.getModel() }, context);
  const lane = await harness.lane("main", context);
  getOrThrow(await lane.prompt("Spin", undefined, context));
  const history = await readHistoryStorage(resources.session, { offset: 0, limit: 100 }, context);
  const answers = history.messages.filter((message) => message.content.includes("still syncing"));
  assert.equal(answers.length, 1);
  const [answer] = answers;
  assert.ok(answer !== undefined);
  assert.equal(answer.role, "assistant");
  const closureData = answer.response_data;
  assert.ok(closureData);
  assert.equal(closureData.intent, "search_bangumi");
  assert.equal(closureData.success, true);
  assert.match(closureData.message ?? "", /still syncing/);
  assert.equal(closureData.status, undefined);
  assert.ok(closureData.data && typeof closureData.data === "object" && "results" in closureData.data);
  assert.equal(history.run?.status, "succeeded");
  await harness.close(context);
});

const ROUTED = { id: "point-2", name: "Shrine", bangumi_id: "456", screenshot_url: "", latitude: 35, longitude: 139 };
const ITINERARY = { ordered_points: [ROUTED], point_count: 1, timed_itinerary: { stops: [], legs: [], total_minutes: 10, total_distance_m: 0, pacing: "normal" } };
/** Work 123 is still syncing; work 456 is complete, so only its search can be routed. */
const REPLIES: Record<string, object> = { "123": { rows: [POINT], synced_at: "2026-09-10", partial: true }, "456": { rows: [ROUTED], synced_at: "2026-09-10" } };
async function mixedCatalog(request: Request): Promise<Response> {
  const { bangumi_id = "" } = await request.json<{ bangumi_id?: string }>();
  return Response.json(REPLIES[bangumi_id] ?? ITINERARY);
}
const toolTurn = (...calls: ReturnType<typeof fauxToolCall>[]) => fauxAssistantMessage(calls, { stopReason: "toolUse" });
const freshSearch = () => fauxToolCall("search_bangumi", { bangumi_id: "456" });
/** The repeat in the third batch carries a closing answer, but the first-time search beside it keeps the turn open. */
const prematureClosure = () => [toolTurn(searchCall("first")), toolTurn(searchCall("again")), toolTurn(searchCall("closing"), freshSearch())];
const planNewestSearch: FauxResponseFactory = ({ messages }) => {
  const refs = messages.flatMap((message) => JSON.stringify(message).match(/(?<=result_ref\W+)[\w-]+/g) ?? []);
  return toolTurn(fauxToolCall("plan_route", { search_result_ref: refs.at(-1) ?? "" }));
};
/** One scripted turn as the visitor sees it: the answer the open page ends on, and the ones a reload shows.
 * A call named "after-respond" finishes only once respond has. */
async function answersOf(steps: FauxResponseStep[]) {
  const resources = await fixture(mixedCatalog);
  const provider = fauxProvider();
  provider.setResponses(steps);
  const models = createModels(); models.setProvider(provider.provider);
  const { harness } = await createPilgrimageHarness({ session: resources.session, toolContext: resources.toolContext, models, model: provider.getModel() }, context);
  const responded = Promise.withResolvers<boolean>();
  harness.events.on("tool_end", (event) => { if (event.toolName === "respond") responded.resolve(true); });
  harness.hooks.on("after_tool", async (event) => { if (event.toolCallId === "after-respond") await responded.promise; return undefined; });
  const lane = await harness.lane("main", context);
  await lane.accept({ kind: "prompt", prompt: "Route", operationId: "answers" }, context);
  const body = nativeWatchResponse(await lane.watch(context), "answers-session", "answers", new SecretScrub()).text();
  await lane.drive({ operationId: "answers" }, context);
  const streamed = [...(await body).matchAll(/"type":"data-response".*?"message":("(?:[^"\\]|\\.)*")/g)].map((match) => JSON.parse(match[1] ?? "") as string);
  const { messages } = await readHistoryStorage(resources.session, { offset: 0, limit: 100 }, context);
  await harness.close(context);
  return { live: streamed.at(-1), history: messages.filter((message) => message.response_data !== null) };
}

void test("native history keeps the route that replaced a closing answer the turn outlived", async () => {
  const { live, history } = await answersOf([...prematureClosure(), planNewestSearch, planNewestSearch, planNewestSearch]);
  assert.match(live ?? "", /Here is the planned route/);
  assert.deepEqual(history.map((message) => message.content), [live]);
  const routeData = history[0]?.response_data;
  assert.ok(routeData);
  assert.equal(routeData.intent, "plan_route");
  assert.equal(routeData.success, true);
  assert.match(routeData.message ?? "", /planned route/);
  const data = routeData.data;
  assert.ok(data !== null && data !== undefined && typeof data === "object" && "itinerary" in data);
});

void test("native history keeps the model's own answer over a closing answer the turn outlived", async () => {
  const { live, history } = await answersOf([...prematureClosure(), toolTurn(fauxToolCall("respond", { kind: "search", message: "The model's own answer." }))]);
  assert.equal(live, "The model's own answer.");
  assert.deepEqual(history.map((message) => message.content), [live]);
});

void test("the open page and native history end on the same answer when one batch gives two and the first finishes last", async () => {
  const { live, history } = await answersOf([toolTurn(searchCall("first")), toolTurn(searchCall("again")),
    toolTurn(searchCall("after-respond"), fauxToolCall("respond", { kind: "search", message: "The model's own answer." }))]);
  assert.equal(live, "The model's own answer.");
  assert.deepEqual(history.map((message) => message.content), [live]);
});
