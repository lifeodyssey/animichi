/**
 * Micro-block schemas — the small, typed UI units the agent stream emits
 * inside an itinerary Session. Each is a strict object and the union
 * discriminates on `kind`, so an unknown or missing kind fails closed.
 */

import { z } from "zod";
import { MAX_CLARIFY_CHOICES, MAX_RESULT_POINTS, MIN_CLARIFY_CHOICES } from "./constants.js";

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

/** A row of 2..6 chips the visitor picks one answer from. The
 * `clarificationId` binds the row to the exact pending clarification
 * revision it answers: when the fox re-asks, the superseded row is retired
 * so a stale chip can never answer the wrong question. Optional because
 * streams minted before revisions existed carry no id. */
export const ClarifyChoiceChipsSchema = z
  .object({
    kind: z.literal("ClarifyChoiceChips"),
    question: z.string().min(1),
    choices: z.array(ClarifyChoiceSchema).min(MIN_CLARIFY_CHOICES).max(MAX_CLARIFY_CHOICES),
    clarificationId: z.number().int().optional(),
  })
  .strict();

/** One selectable Point inside a search-results row. */
export const ResultPointSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
  })
  .strict();

/** The pilgrimage spots a place-selection answer found, as up to six
 * selectable rows: tapping one plans it into the session-scoped draft. */
export const SearchResultPointsSchema = z
  .object({
    kind: z.literal("SearchResultPoints"),
    points: z.array(ResultPointSchema).min(1).max(MAX_RESULT_POINTS),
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
  SearchResultPointsSchema,
]);

export type WeatherRouteCompare = z.infer<typeof WeatherRouteCompareSchema>;
export type TransitWalkStrip = z.infer<typeof TransitWalkStripSchema>;
export type ClarifyChoice = z.infer<typeof ClarifyChoiceSchema>;
export type ClarifyChoiceChips = z.infer<typeof ClarifyChoiceChipsSchema>;
export type PointHoursState = z.infer<typeof PointHoursStateSchema>;
export type PointHoursNotice = z.infer<typeof PointHoursNoticeSchema>;
export type ResultPoint = z.infer<typeof ResultPointSchema>;
export type SearchResultPoints = z.infer<typeof SearchResultPointsSchema>;
export type MicroBlock = z.infer<typeof MicroBlockSchema>;
