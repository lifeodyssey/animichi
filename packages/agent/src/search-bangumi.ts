import type { AgentHarnessTool } from "@earendil-works/pi-agent-core";
import type { Context } from "@earendil-works/pi-agent-core/harness/context";
import { Type } from "typebox";
import { authorizeInvocation, type PilgrimageToolContext } from "./tool-context.ts";
import { committedDetails, turnEntries } from "./current-turn.ts";
import { displayPoints, SearchResultDetails } from "./search-result.ts";
import { partialClosureAnswer } from "./partial-closure.ts";

const parameters = Type.Object({ bangumi_id: Type.String({ pattern: "^[0-9]+$" }) }, { additionalProperties: false });

/** Read-only catalog work is safe to replay; quota is reserved by the stable invocation id.
 * An identical repeat inside one turn replays the committed result, and a partial one ends
 * the turn with the found spots so a looping model cannot spin until the deadline. */
export const searchBangumi: AgentHarnessTool<PilgrimageToolContext, typeof parameters> = {
  name: "search_bangumi", label: "Search pilgrimage points", replay: "safe",
  description: "Fetch catalog points for a resolved bangumi_id. Use the returned result_ref to plan a route.",
  parameters,
  async execute(_id, params, _update, tools, invocation, context) {
    await authorizeInvocation(tools, invocation, context);
    const prior = await priorResult(tools, params.bangumi_id, context);
    if (prior?.partial) return closedRepeat(tools, params.bangumi_id, prior);
    if (prior) return replayedRepeat(params.bangumi_id, prior);
    const result = await tools.catalog.pointsByBangumiId(params, { signal: context.abortSignal });
    return freshResult(params.bangumi_id, displayPoints(result.rows, tools.locale), result.partial ?? false, invocation.invocationId);
  },
};

interface PriorResult { entryId: string; rows: ReturnType<typeof displayPoints>; partial: boolean }

async function priorResult(tools: PilgrimageToolContext, bangumiId: string, context: Context) {
  for (const entry of await turnEntries(tools.session, tools.branch, context)) {
    const parsed = SearchResultDetails.safeParse(committedDetails(entry, "search_bangumi"));
    if (parsed.success && parsed.data.kind === "bangumi" && parsed.data.anime_id === bangumiId) return { entryId: entry.id, rows: parsed.data.rows, partial: parsed.data.partial };
  }
  return undefined;
}

function freshResult(animeId: string, rows: PriorResult["rows"], partial: boolean, resultRef: string) {
  const details = { kind: "bangumi" as const, anime_id: animeId, rows, partial };
  const text = JSON.stringify({ outcome: rows.length ? "ok" : "empty", result_ref: resultRef, row_count: rows.length, partial });
  return { content: [{ type: "text" as const, text }], details };
}

function replayedRepeat(animeId: string, prior: PriorResult) {
  const details = { kind: "bangumi" as const, anime_id: animeId, rows: prior.rows, partial: prior.partial };
  const text = JSON.stringify({ outcome: prior.rows.length ? "ok" : "empty", result_ref: prior.entryId, row_count: prior.rows.length, partial: prior.partial, deduplicated: true });
  return { content: [{ type: "text" as const, text }], details };
}

function closedRepeat(tools: PilgrimageToolContext, animeId: string, prior: PriorResult) {
  const closure = partialClosureAnswer(tools.locale, prior.rows);
  const details = { kind: "bangumi" as const, anime_id: animeId, rows: prior.rows, partial: prior.partial, closure };
  const text = JSON.stringify({ outcome: "closed_partial", result_ref: prior.entryId, row_count: prior.rows.length, partial: true, deduplicated: true });
  return { content: [{ type: "text" as const, text }], details, terminate: true };
}
