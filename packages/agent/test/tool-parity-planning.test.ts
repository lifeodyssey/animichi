/**
 * SUT: the catalog operations `plan_route`, `translate_anime_title`,
 * `web_search` and `respond` actually perform through the production harness
 * (issue #2001). The recording catalog transport returns schema-valid responses,
 * accidental network calls are rejected and checked, and `web_search` uses
 * `tools.webFetch`. Observed operations must match each tool's declaration.
 *
 * test-type: unit.
 */
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { planRoute, respond, searchBangumi, translateAnimeTitle, webSearch, assertDeclaredCatalogCalls, TOOL_CATALOG_OPERATIONS } from "@animichi/agent/tools";
import { fixture, harnessFor } from "./native-tool-fixture.ts";
import { SEEDED_SEARCH_DETAILS, drive, driveToolTurn, forbidNetwork, recordingTransport, toolCallStep, toolTurn } from "./tool-parity-recording.ts";

beforeEach(forbidNetwork);

/** A scripted `search_bangumi` → `respond` turn with in-turn evidence. */
async function driveSeededRespond() {
  const transport = recordingTransport();
  const { repo, toolContext } = await fixture(transport.fetch);
  let respondStart = 0;
  const { harness } = await harnessFor(toolContext, [
    toolCallStep("search_bangumi", { bangumi_id: "123" }),
    () => {
      respondStart = transport.operations.length;
      return toolCallStep("respond", { kind: "search", message: "Points" });
    },
    fauxAssistantMessage("Done."),
  ], [respond, searchBangumi]);
  await driveToolTurn(harness, repo, "search_bangumi", "respond");
  assert.deepEqual(transport.operations.slice(0, respondStart), [...TOOL_CATALOG_OPERATIONS.search_bangumi]);
  return transport.operations.slice(respondStart);
}

/** A turn whose search result is already committed in the branch, then a `plan_route` call on its real ref. */
async function driveSeededPlan() {
  const transport = recordingTransport();
  const { repo, session, toolContext } = await fixture(transport.fetch);
  const branch = await session.createBranch("main", null, BACKGROUND_CONTEXT);
  const ref = await branch.appendMessage({ role: "toolResult", toolCallId: "seed", toolName: "search_bangumi", timestamp: 0,
    isError: false, content: [], details: SEEDED_SEARCH_DETAILS }, BACKGROUND_CONTEXT);
  const { harness } = await harnessFor(toolContext, toolTurn("plan_route", { search_result_ref: ref }), [planRoute]);
  await driveToolTurn(harness, repo, "plan_route");
  return transport.operations;
}

void test("plan_route on a committed search calls exactly planItinerary, and never on a stale ref", async () => {
  const seeded = await driveSeededPlan();
  assertDeclaredCatalogCalls("plan_route", seeded, TOOL_CATALOG_OPERATIONS);
  assert.deepEqual(new Set(seeded), new Set(TOOL_CATALOG_OPERATIONS.plan_route));
  const stale = await drive(planRoute, "plan_route", { search_result_ref: "unknown" });
  assertDeclaredCatalogCalls("plan_route", stale, TOOL_CATALOG_OPERATIONS);
  assert.deepEqual(stale, []);
});

void test("translate_anime_title resolves Chinese titles through the catalog and falls back to the model on a miss", async () => {
  const hit = await drive(translateAnimeTitle, "translate_anime_title", { title: "君の名は。", target_language: "zh" });
  assertDeclaredCatalogCalls("translate_anime_title", hit, TOOL_CATALOG_OPERATIONS);
  assert.deepEqual(new Set(hit), new Set(TOOL_CATALOG_OPERATIONS.translate_anime_title));
  const transport = recordingTransport({ resolve: { outcome: "not_found", reason: "anime_not_found" } });
  const { repo, toolContext } = await fixture(transport.fetch);
  const provider = fauxProvider();
  provider.setResponses([fauxAssistantMessage("未知")]);
  const models = createModels();
  models.setProvider(provider.provider);
  toolContext.translation = { models, model: provider.getModel(), payer: "platform" };
  const { harness } = await harnessFor(toolContext, toolTurn("translate_anime_title", { title: "Unknown", target_language: "zh" }), [translateAnimeTitle]);
  await driveToolTurn(harness, repo, "translate_anime_title");
  assertDeclaredCatalogCalls("translate_anime_title", transport.operations, TOOL_CATALOG_OPERATIONS);
  assert.deepEqual(transport.operations, ["resolve"]);
  assert.equal(provider.state.callCount, 1, "the catalog miss must fall back to the model once");
});

void test("web_search calls no catalog operation, reaching the web only through tools.webFetch", async () => {
  const transport = recordingTransport();
  const { repo, toolContext } = await fixture(transport.fetch);
  let webCalls = 0;
  toolContext.webFetch = () => {
    webCalls += 1;
    return Promise.resolve(new Response('<div class="result"><a class="result__a" href="https://example.test/">T</a><a class="result__snippet">S</a></div>'));
  };
  const { harness } = await harnessFor(toolContext, toolTurn("web_search", { query: "Your Name" }), [webSearch]);
  await driveToolTurn(harness, repo, "web_search");
  assertDeclaredCatalogCalls("web_search", transport.operations, TOOL_CATALOG_OPERATIONS);
  assert.deepEqual(transport.operations, [...TOOL_CATALOG_OPERATIONS.web_search]);
  assert.equal(webCalls, 1);
});

void test("respond validates the answer against turn evidence without any catalog call", async () => {
  const qa = await drive(respond, "respond", { kind: "qa", message: "Hello" });
  assertDeclaredCatalogCalls("respond", qa, TOOL_CATALOG_OPERATIONS);
  assert.deepEqual(qa, [...TOOL_CATALOG_OPERATIONS.respond]);
  const search = await driveSeededRespond();
  assertDeclaredCatalogCalls("respond", search, TOOL_CATALOG_OPERATIONS);
  assert.deepEqual(search, []);
});
