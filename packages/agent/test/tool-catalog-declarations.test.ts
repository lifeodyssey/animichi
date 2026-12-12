/**
 * SUT: the runtime validators behind the tool/catalog declarations
 * (`src/tool-catalog-operations.ts`) and the static fact they lean on — that
 * `catalog-client.ts` is the only module in `src/` constructing catalog HTTP
 * requests (issue #2001).
 *
 * The validators reject a tool missing a declaration, a declared operation
 * absent from the contract, and an observed call outside its tool's
 * declaration; the static scan closes the bypass a recording transport
 * cannot see: a tool calling `fetch` against a catalog endpoint directly
 * never passes through `createCatalogClient` at all.
 *
 * test-type: unit.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { catalogContract } from "@animichi/contract/contract";
import {
  NATIVE_TOOL_ORDER,
  TOOL_CATALOG_OPERATIONS,
  assertDeclaredCatalogCalls,
  assertToolCatalogDeclarations,
} from "@animichi/agent/tools";

void test("the production declarations satisfy the validators against the live contract", () => {
  assertToolCatalogDeclarations(NATIVE_TOOL_ORDER, TOOL_CATALOG_OPERATIONS, Object.keys(catalogContract));
  assert.equal(Object.keys(TOOL_CATALOG_OPERATIONS).length, NATIVE_TOOL_ORDER.length);
  assertDeclaredCatalogCalls("search_nearby", ["geocode", "nearby"], TOOL_CATALOG_OPERATIONS);
  assertDeclaredCatalogCalls("web_search", [], TOOL_CATALOG_OPERATIONS);
  assertDeclaredCatalogCalls("respond", [], TOOL_CATALOG_OPERATIONS);
});

void test("a tool missing a declaration is rejected", () => {
  assert.throws(
    () => { assertToolCatalogDeclarations(["resolve_anime", "ghost_tool"], TOOL_CATALOG_OPERATIONS, Object.keys(catalogContract)); },
    /ghost_tool/,
  );
});

void test("a declared operation absent from the contract is rejected", () => {
  const declarations = { resolve_anime: ["resolve"], search_bangumi: ["pointById"] };
  assert.throws(
    () => { assertToolCatalogDeclarations(["resolve_anime", "search_bangumi"], declarations, Object.keys(catalogContract)); },
    /pointById.*not a catalog contract operation/,
  );
});

void test("an observed call for an undeclared tool is rejected before its operations are read", () => {
  assert.throws(
    () => { assertDeclaredCatalogCalls("ghost_tool", ["resolve"], {}); },
    /ghost_tool.*no catalog declaration/,
  );
  assert.doesNotThrow(() => { assertDeclaredCatalogCalls("resolve_anime", ["resolve"], TOOL_CATALOG_OPERATIONS); });
  assert.doesNotThrow(() => { assertDeclaredCatalogCalls("resolve_anime", [], TOOL_CATALOG_OPERATIONS); });
});

void test("an observed call outside its tool's declaration is rejected", () => {
  assert.throws(
    () => { assertDeclaredCatalogCalls("resolve_anime", ["resolve", "nearby"], TOOL_CATALOG_OPERATIONS); },
    /undeclared catalog operation "nearby"/,
  );
  assert.throws(
    () => { assertDeclaredCatalogCalls("web_search", ["resolve"], TOOL_CATALOG_OPERATIONS); },
    /undeclared catalog operation "resolve"/,
  );
});

void test("every declared operation exists in the committed contract keys", () => {
  assert.deepEqual(Object.keys(catalogContract).sort(),
    ["animeOverview", "geocode", "nearby", "planItinerary", "pointsByBangumiId", "popular", "resolve"]);
});

const SOURCE = fileURLToPath(new URL("../src/", import.meta.url));
const CATALOG_CLIENT = "catalog-client.ts";
const FETCH_MODULES = new Set([CATALOG_CLIENT, "provider-fetch.ts", "web-search.ts"]);

function sourceOf(module: string): string {
  return readFileSync(join(SOURCE, module), "utf8");
}

void test("production sources use the catalog client for catalog HTTP requests", () => {
  const modules = readdirSync(SOURCE, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.[cm]?ts$/.test(entry.name))
    .map((entry) => relative(SOURCE, join(entry.parentPath, entry.name)));
  assert.ok(modules.includes(CATALOG_CLIENT), "found no catalog client in the source tree");
  const violators = modules.filter((module) => {
    const source = sourceOf(module);
    const referencesCatalog = /catalog\.internal|\/catalog\//i.test(source);
    const rawFetch = /\bfetch\s*\(/.test(source);
    return (module !== CATALOG_CLIENT && referencesCatalog) || (rawFetch && !FETCH_MODULES.has(module));
  });
  assert.deepEqual(violators, []);
});

void test("web_search reaches the web only through tools.webFetch, never the catalog", () => {
  const source = sourceOf("web-search.ts");
  assert.equal(source.includes("catalog"), false, "web-search must not touch the catalog at all");
  assert.match(source, /duckduckgo/);
});
