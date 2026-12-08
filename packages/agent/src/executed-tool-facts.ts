import { ResolveOutcome } from "@animichi/contract/models";
import type { HookInvocation } from "@earendil-works/pi-agent-core";
import { Clarification, RouteDetails } from "./pilgrimage-projection.ts";
import { SearchResultDetails } from "./search-result.ts";
import { ExecutedFacts } from "./tool-context-annotations.ts";
import { trustedText } from "./trusted-text.ts";

/** The argument each lookup names its work or place by, and whether its result found anything under that name. */
const ENTITY_LOOKUP: Readonly<Record<string, { argument: string; found: (details: unknown) => boolean }>> = {
  resolve_anime: { argument: "title", found: foundWork }, search_nearby: { argument: "location", found: foundPlace } };

/** These facts come from native after_tool effective arguments and its successful result. */
export function executedToolFacts(event: HookInvocation<"after_tool">) {
  const pacing = executedPacing(event);
  const retainedEntity = lookedUpEntity(event);
  if (!pacing && !retainedEntity) return undefined;
  return { ...(pacing ? { pacing } : {}), ...(retainedEntity ? { retainedEntity } : {}) };
}

/** The name only outlives its result when the lookup found something: the status keeps few names and vouches for each. */
function lookedUpEntity(event: HookInvocation<"after_tool">): string {
  const lookup = ENTITY_LOOKUP[event.toolName];
  const value = lookup?.found(event.details) ? event.args[lookup.argument] : undefined;
  return typeof value === "string" ? trustedText(value, 96) : "";
}

/** One work, or several to choose from. */
function foundWork(details: unknown): boolean {
  const outcome = ResolveOutcome.safeParse(details).data?.outcome;
  return outcome === "resolved" || outcome === "needs_disambiguation";
}

/** Spots around the place, or several places to choose from. */
function foundPlace(details: unknown): boolean {
  const spots = SearchResultDetails.safeParse(details).data?.rows;
  return (spots ?? Clarification.safeParse(details).data?.candidates ?? []).length > 0;
}

function executedPacing(event: HookInvocation<"after_tool">) {
  if (event.toolName !== "plan_route" || event.isError) return undefined;
  const route = RouteDetails.safeParse(event.details);
  if (!route.success || !route.data.itinerary.point_count) return undefined;
  const pacing = ExecutedFacts.shape.pacing.safeParse(event.args.pacing);
  return pacing.success ? pacing.data : undefined;
}
