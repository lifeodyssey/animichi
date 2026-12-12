/**
 * SUT: the catalog operations `resolve_anime`, `search_bangumi` and
 * `search_nearby` actually perform through the production harness (issue
 * #2001). Each tool is driven through `createCatalogClient` over a recording
 * transport whose responses are schema-valid, with accidental network calls
 * rejected and checked. The union of observed operations across each tool's
 * branches must match its catalog declaration.
 *
 * test-type: unit.
 */
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { resolveAnime, searchNearby, assertDeclaredCatalogCalls, TOOL_CATALOG_OPERATIONS } from "@animichi/agent/tools";
import { fixture, harnessFor, pilgrimageHarnessFor } from "./native-tool-fixture.ts";
import { drive, driveToolTurn, forbidNetwork, recordingTransport, toolCallStep, toolTurn } from "./tool-parity-recording.ts";

beforeEach(forbidNetwork);

void test("resolve_anime calls exactly resolve across its hit and miss branches", async () => {
  for (const overrides of [
    {},
    { resolve: { outcome: "not_found", reason: "anime_not_found" } },
  ]) {
    const operations = await drive(resolveAnime, "resolve_anime", { title: "Your Name" }, overrides);
    assertDeclaredCatalogCalls("resolve_anime", operations, TOOL_CATALOG_OPERATIONS);
    assert.deepEqual(new Set(operations), new Set(TOOL_CATALOG_OPERATIONS.resolve_anime));
  }
});

void test("search_bangumi calls pointsByBangumiId once for a fresh search and never for a deduplicated repeat", async () => {
  const transport = recordingTransport();
  const { repo, toolContext } = await fixture(transport.fetch);
  const { harness } = await pilgrimageHarnessFor(toolContext, [
    toolCallStep("search_bangumi", { bangumi_id: "123" }),
    toolCallStep("search_bangumi", { bangumi_id: "123" }),
    fauxAssistantMessage("Done."),
  ]);
  await driveToolTurn(harness, repo, "search_bangumi", "search_bangumi");
  assertDeclaredCatalogCalls("search_bangumi", transport.operations, TOOL_CATALOG_OPERATIONS);
  assert.deepEqual(transport.operations, [...TOOL_CATALOG_OPERATIONS.search_bangumi]);
});

void test("search_nearby with a named place geocodes then searches nearby, covering its whole declaration", async () => {
  const operations = await drive(searchNearby, "search_nearby", { location: "Kamakura" });
  assertDeclaredCatalogCalls("search_nearby", operations, TOOL_CATALOG_OPERATIONS);
  assert.deepEqual(new Set(operations), new Set(TOOL_CATALOG_OPERATIONS.search_nearby));
});

void test("search_nearby on the shared origin skips geocoding, and an ambiguous place stops before nearby", async () => {
  const transport = recordingTransport();
  const { repo, toolContext } = await fixture(transport.fetch);
  toolContext.origin = { lat: 35, lng: 139 };
  const { harness } = await harnessFor(toolContext, toolTurn("search_nearby", {}), [searchNearby]);
  await driveToolTurn(harness, repo, "search_nearby");
  assert.deepEqual(transport.operations, ["nearby"]);
  const ambiguous = {
    candidates: [
      { id: "a", label: "A", name: "A", lat: 35, lng: 139, kind: "city", source: "seed" },
      { id: "b", label: "B", name: "B", lat: 36, lng: 140, kind: "city", source: "seed" },
    ],
  };
  const operations = await drive(searchNearby, "search_nearby", { location: "Ambiguous" }, { geocode: ambiguous });
  assertDeclaredCatalogCalls("search_nearby", operations, TOOL_CATALOG_OPERATIONS);
  assert.deepEqual(operations, ["geocode"]);
});
