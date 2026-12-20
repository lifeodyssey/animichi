/**
 * Micro-block schemas — the small, typed UI units the agent stream emits
 * inside an itinerary Session. Each is a strict object and the union
 * discriminates on `kind`, so an unknown or missing kind fails closed.
 */

import { z } from "zod";
import { MAX_CLARIFY_CHOICES, MIN_CLARIFY_CHOICES } from "./constants.js";

/** Side-by-side weather comparison for two candidate Itinerary dates. */
export const WeatherRouteCompareSchema = z
  .object({
    kind: z.literal("WeatherRouteCompare"),
    firstLabel: z.string().min(1),
    firstSummary: z.string().min(1),
    secondLabel: z.string().min(1),
    secondSummary: z.string().min(1),
  })
  .strict();

/** The transit/walk strip: explicit integer minutes for each leg mode. */
export const TransitWalkStripSchema = z
  .object({
    kind: z.literal("TransitWalkStrip"),
    transitMinutes: z.number().int().nonnegative(),
    walkMinutes: z.number().int().nonnegative(),
  })
  .strict();

/** One choice chip inside a clarification row. */
export const ClarifyChoiceSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
  })
  .strict();

/** A row of 2..6 chips the visitor picks one answer from. */
export const ClarifyChoiceChipsSchema = z
  .object({
    kind: z.literal("ClarifyChoiceChips"),
    question: z.string().min(1),
    choices: z.array(ClarifyChoiceSchema).min(MIN_CLARIFY_CHOICES).max(MAX_CLARIFY_CHOICES),
  })
  .strict();

/** Opening-hours state of one Point, as the host knows it right now. */
export const PointHoursStateSchema = z.enum(["open", "closing_soon", "closed", "hours_unknown"]);

/** A notice over one Point's opening hours. */
export const PointHoursNoticeSchema = z
  .object({
    kind: z.literal("PointHoursNotice"),
    pointId: z.string().min(1),
    state: PointHoursStateSchema,
    detail: z.string().optional(),
  })
  .strict();

export const MicroBlockSchema = z.discriminatedUnion("kind", [
  WeatherRouteCompareSchema,
  TransitWalkStripSchema,
  ClarifyChoiceChipsSchema,
  PointHoursNoticeSchema,
]);

export type WeatherRouteCompare = z.infer<typeof WeatherRouteCompareSchema>;
export type TransitWalkStrip = z.infer<typeof TransitWalkStripSchema>;
export type ClarifyChoice = z.infer<typeof ClarifyChoiceSchema>;
export type ClarifyChoiceChips = z.infer<typeof ClarifyChoiceChipsSchema>;
export type PointHoursState = z.infer<typeof PointHoursStateSchema>;
export type PointHoursNotice = z.infer<typeof PointHoursNoticeSchema>;
export type MicroBlock = z.infer<typeof MicroBlockSchema>;
