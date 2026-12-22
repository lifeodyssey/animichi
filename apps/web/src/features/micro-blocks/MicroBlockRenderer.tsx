/**
 * `MicroBlockRenderer` — the boundary of the closed 4-block catalog. It
 * runs `MicroBlockSchema.safeParse()` exactly once on the untrusted payload:
 * a valid block becomes the deterministic `@json-render` spec and renders
 * through the catalog registry, while any rejection — wrong shape, unknown
 * `kind`, extra keys under `.strict()`, out-of-range choices, negative
 * minutes — fails closed to plain text. The fallback is rendered as a text
 * node inside a plain element, so a hostile string can never become markup,
 * and the renderer never throws. The catalog revalidates the built spec as
 * the second gate, so a catalog/schema drift degrades to the same safe text.
 */

import { useMemo } from "react";
import { JSONUIProvider, Renderer } from "@json-render/react";
import { MicroBlockSchema } from "@animichi/contract";
import { cn } from "../../lib/utils";
import { createMicroBlockRegistry, type MicroBlockRegistry } from "./catalog";
import { type MicroBlockLabels, microBlockLabels } from "./lib/labels";
import { type MicroBlockSpec, microBlockSpecOf, validateMicroBlockSpec, type MicroBlockRuntime } from "./lib/micro-block-spec";

export type MicroBlockRendererProps = Readonly<{
  /** Untrusted micro-block payload — validated here, once. */
  block: unknown;
  /** Plain-text fallback when validation fails; defaults to the localized notice. */
  fallbackText?: string;
  selectedChoiceId?: string;
  disabled?: boolean;
  onSelectChoice?: (choiceId: string) => void;
  /* The selectable Points a search-results row offers: the host's own
   * candidate-plan lane, never agent-authored. */
  onSelectPoint?: (pointId: string) => void;
  labels?: Partial<MicroBlockLabels>;
  className?: string;
}>;

function FallbackText({ text, className }: Readonly<{ text: string; className?: string }>) {
  return <span data-micro-block-fallback="" className={cn("text-body text-ink-secondary", className)}>{text}</span>;
}

function specOrNull(block: Parameters<typeof microBlockSpecOf>[0], runtime: MicroBlockRuntime): MicroBlockSpec | null {
  const spec = microBlockSpecOf(block, runtime);
  return validateMicroBlockSpec(spec) ? spec : null;
}

function SpecSurface({ spec, registry, kind, className }: Readonly<{ spec: MicroBlockSpec; registry: MicroBlockRegistry["registry"]; kind: string; className?: string }>) {
  return (
    <div data-micro-block={kind} className={className}>
      <JSONUIProvider registry={registry}><Renderer spec={spec} registry={registry} /></JSONUIProvider>
    </div>
  );
}

export function MicroBlockRenderer({ block, fallbackText, selectedChoiceId, disabled, onSelectChoice, onSelectPoint, labels, className }: MicroBlockRendererProps) {
  const chrome = useMemo(() => microBlockLabels(labels), [labels]);
  const { registry } = useMemo(() => createMicroBlockRegistry(chrome), [chrome]);
  const parsed = MicroBlockSchema.safeParse(block);
  const spec = parsed.success ? specOrNull(parsed.data, { selectedChoiceId, disabled, onSelectChoice, onSelectPoint }) : null;
  if (!parsed.success || spec === null) return <FallbackText text={fallbackText ?? chrome.invalidBlockNotice} className={className} />;
  return <SpecSurface spec={spec} registry={registry} kind={parsed.data.kind} className={className} />;
}
