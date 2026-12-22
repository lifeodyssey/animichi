/**
 * Deterministic spec mapping: one validated `MicroBlock` becomes one
 * `@json-render` spec with a single root element of the block's own kind.
 * The mapping is total — every payload field the contract validates lands in
 * `props` verbatim except the `kind` discriminator, which becomes the
 * element `type`. `validateMicroBlockSpec` is the second fail-closed gate:
 * it proves the deterministic builder output still satisfies the catalog,
 * so a schema/catalog drift falls back to plain text instead of rendering
 * half-valid markup.
 */

import type { MicroBlock } from "@animichi/contract";
import { microBlockCatalog } from "../catalog";

/** The catalog's validated spec type, read off the catalog's own type marker. */
type CatalogSpec = typeof microBlockCatalog extends { readonly _specType: infer S } ? S : never;
type CatalogElement = CatalogSpec extends { elements: Record<string, infer E> } ? E : never;

export type MicroBlockSpec = CatalogSpec;

/** Interaction props the host injects at render time — never agent-authored. */
export type MicroBlockRuntime = Readonly<{
  selectedChoiceId?: string;
  disabled?: boolean;
  onSelectChoice?: (choiceId: string) => void;
  /* The selectable Points a search-results row offers: tapping one plans it
   * into the draft through the host's own candidate lane, never inside the
   * agent-authored payload. */
  onSelectPoint?: (pointId: string) => void;
}>;

const ROOT_KEY = "micro-block";

function element(type: string, props: Readonly<Record<string, unknown>>): CatalogElement {
  return { type, props, children: [] };
}

function clarifyProps(block: MicroBlock & { kind: "ClarifyChoiceChips" }, runtime: MicroBlockRuntime): Record<string, unknown> {
  return {
    question: block.question,
    choices: block.choices,
    ...(block.clarificationId === undefined ? {} : { clarificationId: block.clarificationId }),
    selectedChoiceId: runtime.selectedChoiceId,
    disabled: runtime.disabled,
    onSelectChoice: runtime.onSelectChoice,
  };
}

function elementProps(block: MicroBlock, runtime: MicroBlockRuntime): Record<string, unknown> {
  if (block.kind === "ClarifyChoiceChips") return clarifyProps(block, runtime);
  if (block.kind === "WeatherRouteCompare") return { firstLabel: block.firstLabel, firstSummary: block.firstSummary, secondLabel: block.secondLabel, secondSummary: block.secondSummary };
  if (block.kind === "TransitWalkStrip") return { transitMinutes: block.transitMinutes, walkMinutes: block.walkMinutes };
  if (block.kind === "SearchResultPoints") return { points: block.points, disabled: runtime.disabled, onSelectPoint: runtime.onSelectPoint };
  return { pointId: block.pointId, state: block.state, detail: block.detail };
}

export function microBlockSpecOf(block: MicroBlock, runtime: MicroBlockRuntime = {}): MicroBlockSpec {
  return { root: ROOT_KEY, elements: { [ROOT_KEY]: element(block.kind, elementProps(block, runtime)) } };
}

/** The second gate: the built spec must satisfy the catalog exactly. */
export function validateMicroBlockSpec(spec: MicroBlockSpec): boolean {
  return microBlockCatalog.validate(spec).success;
}
