import { sanitizePersistedOriginUrls } from "@animichi/contract/anitabi-display";
import type { AgentHarnessTool } from "@earendil-works/pi-agent-core";
import type { Context } from "@earendil-works/pi-agent-core/harness/context";
import { Type } from "typebox";
import { authorizeInvocation, type PilgrimageToolContext } from "./tool-context.ts";
import { committedDetails, turnAnchor, turnEntries } from "./current-turn.ts";
import { displayPoints, SearchResultDetails } from "./search-result.ts";
const parameters = Type.Object({ bangumi_id: Type.String({ pattern: "^[0-9]+$" }) }, { additionalProperties: false });
/** Read-only catalog work is safe to replay; quota is reserved by the stable invocation id.
 * An identical repeat inside one turn replays the committed result instead of re-querying,
 * and parallel twins in one batch share a single in-flight catalog call. */
export const searchBangumi: AgentHarnessTool<PilgrimageToolContext, typeof parameters> = {
  name: "search_bangumi", label: "Search pilgrimage points", replay: "safe",
  description: "Fetch catalog points for a resolved bangumi_id. Use the returned result_ref to plan a route.",
  parameters,
  async execute(_id, params, _update, tools, invocation, context) {
    await authorizeInvocation(tools, invocation, context);
    const prior = await priorResult(tools, params.bangumi_id, context);
    if (prior) return replayedRepeat(params.bangumi_id, prior);
    const shared = await sharedFetch(tools, params, context);
    return freshResult(params.bangumi_id, shared.rows, shared.partial, invocation.invocationId);
  },
};
interface PriorResult { entryId: string; rows: ReturnType<typeof displayPoints>; partial: boolean }
type InFlightSearch = Map<string, Promise<{ rows: PriorResult["rows"]; partial: boolean }>>;
const inFlight = new WeakMap<PilgrimageToolContext, InFlightSearch>();
/** Twin calls in one parallel batch share the catalog call; a failed share falls back to a real retry. */
async function sharedFetch(tools: PilgrimageToolContext, params: { bangumi_id: string }, context: Context) {
  const map: InFlightSearch = inFlight.get(tools) ?? new Map();
  inFlight.set(tools, map);
  const entries = await turnEntries(tools.session, tools.branch, context);
  const key = `${turnAnchor(entries)}:${params.bangumi_id}`;
  const pending = map.get(key);
  if (pending) return pending.catch(() => fetchOnce(tools, params, map, key, context));
  return fetchOnce(tools, params, map, key, context);
}
function fetchOnce(tools: PilgrimageToolContext, params: { bangumi_id: string }, map: InFlightSearch, key: string, context: Context) {
  const promise = (async () => {
    const result = await tools.catalog.pointsByBangumiId(params, { signal: context.abortSignal });
    return { rows: displayPoints(result.rows, tools.locale), partial: result.partial ?? false };
  })();
  map.set(key, promise);
  void promise.then(() => map.delete(key), () => map.delete(key));
  return promise;
}
/** The turn's first result, so every repeat hands the model the same ref and a plan on it reads as a repeat too. */
async function priorResult(tools: PilgrimageToolContext, bangumiId: string, context: Context) {
  for (const entry of (await turnEntries(tools.session, tools.branch, context)).reverse()) {
    const parsed = SearchResultDetails.safeParse(sanitizePersistedOriginUrls(committedDetails(entry, "search_bangumi")));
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
