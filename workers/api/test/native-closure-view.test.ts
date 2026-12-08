import assert from "node:assert/strict";
import test from "node:test";
import { getOrThrow } from "@earendil-works/pi-agent-core";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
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
  assert.deepEqual(answer.response_data, { intent: "search_bangumi", success: true });
  assert.equal(history.run?.status, "succeeded");
  await harness.close(context);
});
