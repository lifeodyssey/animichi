/**
 * SUT: the catalog operations `plan_route`, `translate_anime_title`,
 * `web_search` and `respond` actually perform through the production harness
 * (issue #2001). Driven through `createCatalogClient` over a recording
 * transport with schema-valid responses, `globalThis.fetch` stubbed to throw
 * unconditionally, and `web_search` confined to `tools.webFetch`; the
 * recorded catalog operations must stay inside each tool's declaration —
 * empty for `web_search` and `respond`.
 *
 * test-type: unit.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { planRoute, respond, searchBangumi, translateAnimeTitle, webSearch, assertDeclaredCatalogCalls, TOOL_CATALOG_OPERATIONS } from "@animichi/agent/tools";
import { fixture, harnessFor } from "./native-tool-fixture.ts";
import { SEEDED_SEARCH_DETAILS, recordingTransport, toolCallStep, toolTurn } from "./tool-parity-recording.ts";

const realFetch = globalThis.fetch;
function forbidNetwork() {
  globalThis.fetch = () => Promise.reject(new Error("parity tests never reach a real upstream"));
  return () => { globalThis.fetch = realFetch; };
}

async function drive(tool: NonNullable<Parameters<typeof harnessFor>[2]>[number], name: string, args: Parameters<typeof toolTurn>[1], overrides = {}) {
  const transport = recordingTransport(overrides);
  const { repo, toolContext } = await fixture(transport.fetch);
  const { harness } = await harnessFor(toolContext, toolTurn(name, args), [tool]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("go", undefined, BACKGROUND_CONTEXT);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
  return transport.operations;
}

/** A scripted `search_bangumi` → `respond` turn: `respond`'s search validation runs on in-turn evidence, no extra catalog call. */
async function driveSeededRespond() {
  const transport = recordingTransport();
  const { repo, toolContext } = await fixture(transport.fetch);
  const { harness } = await harnessFor(toolContext, [
    toolCallStep("search_bangumi", { bangumi_id: "123" }),
    toolCallStep("respond", { kind: "search", message: "Points" }),
    fauxAssistantMessage("Done."),
  ], [respond, searchBangumi]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("go", undefined, BACKGROUND_CONTEXT);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
  return transport.operations.slice(1);
}

/** A turn whose search result is already committed in the branch, then a `plan_route` call on its real ref. */
async function driveSeededPlan() {
  const transport = recordingTransport();
  const { repo, session, toolContext } = await fixture(transport.fetch);
  const branch = await session.createBranch("main", null, BACKGROUND_CONTEXT);
  const ref = await branch.appendMessage({ role: "toolResult", toolCallId: "seed", toolName: "search_bangumi", timestamp: 0,
    isError: false, content: [], details: SEEDED_SEARCH_DETAILS }, BACKGROUND_CONTEXT);
  const { harness } = await harnessFor(toolContext, toolTurn("plan_route", { search_result_ref: ref }), [planRoute]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("go", undefined, BACKGROUND_CONTEXT);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
  return transport.operations;
}

void test("plan_route on a committed search calls exactly planItinerary, and never on a stale ref", async () => {
  const restore = forbidNetwork();
  try {
    const seeded = await driveSeededPlan();
    assertDeclaredCatalogCalls("plan_route", seeded, TOOL_CATALOG_OPERATIONS);
    assert.deepEqual(new Set(seeded), new Set(TOOL_CATALOG_OPERATIONS.plan_route));
    const stale = await drive(planRoute, "plan_route", { search_result_ref: "unknown" });
    assertDeclaredCatalogCalls("plan_route", stale, TOOL_CATALOG_OPERATIONS);
    assert.deepEqual(stale, []);
  } finally { restore(); }
});

void test("translate_anime_title resolves Chinese titles through the catalog and falls back to the model on a miss", async () => {
  const restore = forbidNetwork();
  try {
    const hit = await drive(translateAnimeTitle, "translate_anime_title", { title: "君の名は。", target_language: "zh" });
    assertDeclaredCatalogCalls("translate_anime_title", hit, TOOL_CATALOG_OPERATIONS);
    assert.deepEqual(new Set(hit), new Set(TOOL_CATALOG_OPERATIONS.translate_anime_title));
    const miss = { resolve: { outcome: "not_found", reason: "anime_not_found" } };
    const transport = recordingTransport(miss);
    const { repo, toolContext } = await fixture(transport.fetch);
    const provider = fauxProvider();
    provider.setResponses([]);
    const models = createModels();
    models.setProvider(provider.provider);
    toolContext.translation = { models, model: provider.getModel(), payer: "platform" };
    const { harness } = await harnessFor(toolContext, toolTurn("translate_anime_title", { title: "Unknown", target_language: "zh" }), [translateAnimeTitle]);
    await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("go", undefined, BACKGROUND_CONTEXT);
    await harness.close(BACKGROUND_CONTEXT);
    await repo.close(BACKGROUND_CONTEXT);
    assertDeclaredCatalogCalls("translate_anime_title", transport.operations, TOOL_CATALOG_OPERATIONS);
    assert.deepEqual(transport.operations, ["resolve"]);
    assert.ok(provider.state.callCount > 0, "the catalog miss must fall back to the model");
  } finally { restore(); }
});

void test("web_search calls no catalog operation, reaching the web only through tools.webFetch", async () => {
  const restore = forbidNetwork();
  try {
    const transport = recordingTransport();
    const { repo, toolContext } = await fixture(transport.fetch);
    let webCalls = 0;
    toolContext.webFetch = () => {
      webCalls += 1;
      return Promise.resolve(new Response('<div class="result"><a class="result__a" href="https://example.test/">T</a><a class="result__snippet">S</a></div>'));
    };
    const { harness } = await harnessFor(toolContext, toolTurn("web_search", { query: "Your Name" }), [webSearch]);
    await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("go", undefined, BACKGROUND_CONTEXT);
    await harness.close(BACKGROUND_CONTEXT);
    await repo.close(BACKGROUND_CONTEXT);
    assertDeclaredCatalogCalls("web_search", transport.operations, TOOL_CATALOG_OPERATIONS);
    assert.deepEqual(transport.operations, [...TOOL_CATALOG_OPERATIONS.web_search]);
    assert.equal(webCalls, 1);
  } finally { restore(); }
});

void test("respond validates the answer against turn evidence without any catalog call", async () => {
  const restore = forbidNetwork();
  try {
    const qa = await drive(respond, "respond", { kind: "qa", message: "Hello" });
    assertDeclaredCatalogCalls("respond", qa, TOOL_CATALOG_OPERATIONS);
    assert.deepEqual(qa, [...TOOL_CATALOG_OPERATIONS.respond]);
    const search = await driveSeededRespond();
    assertDeclaredCatalogCalls("respond", search, TOOL_CATALOG_OPERATIONS);
    assert.deepEqual(search, []);
  } finally { restore(); }
});
