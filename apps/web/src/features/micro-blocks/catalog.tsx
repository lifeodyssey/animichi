/**
 * The closed 4-block `@json-render` catalog (ADR-0013 Tier 2). The catalog
 * is a static registry — nothing swaps it (spec §3.2 fake seam #5) — and its
 * component prop schemas mirror the contract's strict wire schemas exactly,
 * minus the `kind` discriminator the renderer strips into the element `type`.
 * Runtime-only props (`selectedChoiceId`, `disabled`, `onSelectChoice`) are
 * declared as optional `z.custom` entries so a deterministic spec survives
 * catalog validation with its interaction wiring intact; they never appear
 * in generated prompts because the agent never authors them.
 *
 * `createMicroBlockRegistry` is a factory rather than a module singleton:
 * the chrome labels (transit/walk units, hours-state names) close over the
 * registry adapters so they reach the blocks as ordinary props without ever
 * riding inside the strict wire schema. `MicroBlockRenderer` memoizes one
 * registry per labels identity.
 */

import { z } from "zod";
import { defineCatalog } from "@json-render/core";
import { defineRegistry } from "@json-render/react";
import { schema } from "@json-render/react/schema";
import { MAX_CLARIFY_CHOICES, MIN_CLARIFY_CHOICES } from "@animichi/contract";
import { ClarifyChoiceChipsBlock } from "./ClarifyChoiceChipsBlock";
import { PointHoursNoticeBlock } from "./PointHoursNoticeBlock";
import { TransitWalkStripBlock } from "./TransitWalkStripBlock";
import { WeatherRouteCompareBlock } from "./WeatherRouteCompareBlock";
import type { MicroBlockLabels } from "./lib/labels";

const selectChoiceCallback = z.custom<(choiceId: string) => void>((value) => typeof value === "function").optional();

const ClarifyChoiceWireSchema = z.object({ id: z.string().min(1), label: z.string().min(1) }).strict();

export const microBlockCatalog = defineCatalog(schema, {
  components: {
    WeatherRouteCompare: {
      props: z
        .object({
          firstLabel: z.string().min(1),
          firstSummary: z.string().min(1),
          secondLabel: z.string().min(1),
          secondSummary: z.string().min(1),
        })
        .strict(),
      description: "Side-by-side weather comparison for two candidate Itinerary dates",
    },
    TransitWalkStrip: {
      props: z
        .object({
          transitMinutes: z.number().int().nonnegative(),
          walkMinutes: z.number().int().nonnegative(),
        })
        .strict(),
      description: "Compact strip separating transit minutes from walk minutes",
    },
    ClarifyChoiceChips: {
      props: z
        .object({
          question: z.string().min(1),
          choices: z.array(ClarifyChoiceWireSchema).min(MIN_CLARIFY_CHOICES).max(MAX_CLARIFY_CHOICES),
          selectedChoiceId: z.string().min(1).optional(),
          disabled: z.boolean().optional(),
          onSelectChoice: selectChoiceCallback,
        })
        .strict(),
      events: ["select"],
      description: "A clarification question with 2..6 single-select choice chips",
    },
    PointHoursNotice: {
      props: z
        .object({
          pointId: z.string().min(1),
          state: z.enum(["open", "closing_soon", "closed", "hours_unknown"]),
          detail: z.string().optional(),
        })
        .strict(),
      description: "Opening-hours closure or seasonal warning for one Point",
    },
  },
  actions: {},
});

export type MicroBlockCatalog = typeof microBlockCatalog;
export type MicroBlockRegistry = ReturnType<typeof createMicroBlockRegistry>;

/* Each adapter is a thin wire from the json-render component context onto
 * the block component's own props: wire fields arrive through the spec, the
 * chrome labels close over the factory argument. */
export function createMicroBlockRegistry(labels: MicroBlockLabels) {
  return defineRegistry(microBlockCatalog, {
    components: {
      WeatherRouteCompare: ({ props }) => <WeatherRouteCompareBlock {...props} />,
      TransitWalkStrip: ({ props }) => <TransitWalkStripBlock {...props} labels={labels} />,
      ClarifyChoiceChips: ({ props }) => <ClarifyChoiceChipsBlock {...props} />,
      PointHoursNotice: ({ props }) => <PointHoursNoticeBlock {...props} labels={labels} />,
    },
  });
}
