import type { AgentHarnessTool } from "@earendil-works/pi-agent-core";
import type { Context } from "@earendil-works/pi-agent-core/harness/context";
import { Type, type Static } from "typebox";
import { z } from "zod";
import { authorizeInvocation, type PilgrimageToolContext } from "./tool-context.ts";
import { committedDetails, turnEntries } from "./current-turn.ts";
import { displayPoints, readSearchResult } from "./search-result.ts";
import { partialClosureAnswer } from "./partial-closure.ts";

const parameters = Type.Object({ search_result_ref: Type.String({ minLength: 1 }),
  pacing: Type.Optional(Type.Union([Type.Literal("chill"), Type.Literal("normal"), Type.Literal("packed")])) }, { additionalProperties: false });

/** A pending-sync plan records what it was asked, so an identical repeat ends the turn
 * with the found spots instead of looping on pending_sync until the deadline. */
const pendingRepeatDetails = z.object({ status: z.literal("pending_sync"), search_result_ref: z.string(), pacing: z.string().nullable() });

/** Catalog itinerary planning reads stored points; it does not book travel or persist an itinerary externally. */
export const planRoute: AgentHarnessTool<PilgrimageToolContext, typeof parameters> = {
  name: "plan_route", label: "Plan a walking route", replay: "safe", parameters,
  description: "Plan the exact catalog result identified by search_result_ref. Never invent a ref or point.",
  async execute(_id, params, _update, tools, invocation, context) {
    await authorizeInvocation(tools, invocation, context);
    const search = await readSearchResult(tools.session, tools.branch, params.search_result_ref, context);
    if (!search || search.partial || !search.rows.length) return unavailable(search, params, tools, context);
    const itinerary = await tools.catalog.planItinerary({ point_ids: search.rows.map((point) => point.id), pacing: params.pacing, origin: tools.origin }, { signal: context.abortSignal });
    if (itinerary.ordered_points.some((point) => !search.rows.some((offered) => offered.id === point.id && offered.latitude === point.latitude && offered.longitude === point.longitude))) throw new Error("Catalog returned an unoffered route point");
    const details = { itinerary: { ...itinerary, ordered_points: displayPoints(itinerary.ordered_points, tools.locale) }, source_ref: params.search_result_ref };
    const text = JSON.stringify({ status: itinerary.point_count ? "ok" : "empty", itinerary_ref: invocation.invocationId, ordered_point_ids: itinerary.ordered_points.map((point) => point.id), point_count: itinerary.point_count, total_minutes: itinerary.timed_itinerary.total_minutes });
    return { content: [{ type: "text", text }], details };
  },
};

async function unavailable(search: Awaited<ReturnType<typeof readSearchResult>>, params: Static<typeof parameters>, tools: PilgrimageToolContext, context: Context) {
  const details = { status: !search ? "stale_ref" as const : search.partial ? "pending_sync" as const : "empty" as const,
    ...(search?.partial ? { search_result_ref: params.search_result_ref, pacing: params.pacing ?? null } : {}) };
  return search?.partial && await pendingRepeat(tools, params, context)
    ? closed(details, partialClosureAnswer(tools.locale, search.rows))
    : { content: [{ type: "text" as const, text: JSON.stringify(details) }], details };
}

async function pendingRepeat(tools: PilgrimageToolContext, params: Static<typeof parameters>, context: Context) {
  for (const entry of await turnEntries(tools.session, tools.branch, context)) {
    const prior = pendingRepeatDetails.safeParse(committedDetails(entry, "plan_route"));
    if (prior.success && sameRequest(prior.data, params)) return true;
  }
  return false;
}

function sameRequest(prior: { search_result_ref: string; pacing: string | null }, params: Static<typeof parameters>) {
  return prior.search_result_ref === params.search_result_ref && prior.pacing === (params.pacing ?? null);
}

function closed(details: Record<string, unknown>, closure: ReturnType<typeof partialClosureAnswer>) {
  const text = JSON.stringify({ status: "closed_partial", ...details, deduplicated: true });
  return { content: [{ type: "text" as const, text }], details: { ...details, closure }, terminate: true as const };
}
