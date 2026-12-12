/**
 * The exact `catalogContract` operations each production tool in
 * `NATIVE_TOOLS` may call (issue #2001). Two machine checks read this one
 * table:
 *
 *  - compile time: keys of `catalogContract` are the only values this type
 *    admits, so a catalog operation renamed away fails typecheck;
 *  - runtime: `assertToolCatalogDeclarations` / `assertDeclaredCatalogCalls`
 *    reject a tool in `NATIVE_TOOLS` missing a declaration, a declared
 *    operation absent from `Object.keys(catalogContract)`, and an observed
 *    catalog call outside its tool's declaration.
 *
 * The declarations are the tool's whole catalog vocabulary, across ALL of
 * its branches: `search_nearby` may call `geocode` only when the invocation
 * names a place, `translate_anime_title` reaches `resolve` only for a
 * Chinese target, and `plan_route` short-circuits before `planItinerary`
 * when its ref is stale — the declaration is what the tool is permitted to
 * call, not what one invocation did.
 */

import type { CatalogContract } from "@animichi/contract/contract";

/** One operation the catalog contract publishes. Type-only: this module imports no runtime schema. */
export type CatalogOperation = keyof CatalogContract;

/** The catalog operations each production tool may call, keyed by its exact advertised tool name. */
export const TOOL_CATALOG_OPERATIONS = {
  resolve_anime: ["resolve"],
  search_bangumi: ["pointsByBangumiId"],
  search_nearby: ["geocode", "nearby"],
  plan_route: ["planItinerary"],
  translate_anime_title: ["resolve"],
  web_search: [],
  respond: [],
} as const satisfies Record<string, readonly CatalogOperation[]>;

/** Declarations must hold for every tool: each declared operation exists in the contract, and every tool is declared. */
export function assertToolCatalogDeclarations(
  toolNames: readonly string[],
  declarations: Readonly<Record<string, readonly string[]>>,
  contractKeys: readonly string[],
): void {
  for (const name of toolNames) {
    if (!Object.hasOwn(declarations, name)) throw new Error(`Tool "${name}" has no catalog declaration`);
  }
  for (const [name, operations] of Object.entries(declarations)) assertContractOperations(name, operations, contractKeys);
}

function assertContractOperations(name: string, operations: readonly string[], contractKeys: readonly string[]): void {
  for (const operation of operations) {
    if (!contractKeys.includes(operation)) throw new Error(`Tool "${name}" declares "${operation}", which is not a catalog contract operation`);
  }
}

/** An observed catalog call must stay inside its tool's declaration; the set may be smaller (branch coverage) but never wider. */
export function assertDeclaredCatalogCalls(
  toolName: string,
  observed: readonly string[],
  declarations: Readonly<Record<string, readonly string[]>>,
): void {
  const declared = declarations[toolName];
  if (!declared) throw new Error(`Tool "${toolName}" has no catalog declaration`);
  for (const operation of observed) {
    if (!declared.includes(operation)) throw new Error(`Tool "${toolName}" called undeclared catalog operation "${operation}"`);
  }
}
