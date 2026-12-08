import { ChatResponseDataPart } from "@animichi/contract";
import type { AgentHarnessOptions, HookInvocation, JsonValue } from "@earendil-works/pi-agent-core";
import type { Context } from "@earendil-works/pi-agent-core/harness/context";
import type { Entry, Session } from "@earendil-works/pi-agent-core/harness/session";
import type { z } from "zod";
import { ExecutionWitness } from "./execution-witness.ts";
import { turnEntries } from "./current-turn.ts";
import { foundClosureAnswer, partialClosureAnswer, routeClosureAnswer } from "./partial-closure.ts";
import { RouteDetails } from "./pilgrimage-projection.ts";
import { SearchResultDetails } from "./search-result.ts";
import type { PilgrimageToolContext } from "./tool-context.ts";

type ToolContextOption = AgentHarnessOptions<PilgrimageToolContext>["toolContext"];
type RouteAnswer = z.infer<typeof RouteDetails>;
type SearchAnswer = z.infer<typeof SearchResultDetails>;

/**
 * One termination rule for every looping shape: a batch of calls that adds no first-time success
 * closes the turn with a server-authored answer. Repeats, errors and plans that produced no route are
 * not new work, and the first error keeps its retry, so the turn closes only after two consecutive
 * batches with nothing new.
 * The rule only guards partially synced work: a turn that never found a partial work behaves as
 * before and never force-closes.
 */
export function closureHook(session: Session, toolContext: ToolContextOption) {
  return async (event: HookInvocation<"after_tool">, context: Context) => {
    if (event.toolName === "respond" && !event.isError) return undefined;
    const turn = await turnEntries(session, event.lane, context);
    if (!sawPartialWork(turn) || !shouldClose(event, turn)) return undefined;
    const locale = await closureLocale(toolContext, context);
    const details = (event.details as Record<string, JsonValue> | undefined) ?? {};
    const closure = turnClosureAnswer(locale, turn) as unknown as JsonValue;
    return { terminate: true, details: { ...details, closure } };
  };
}
/** The locale rides on the tool context, plain or as a per-drive factory the drive context resolves. */
async function closureLocale(toolContext: ToolContextOption, context: Context): Promise<string> {
  const resolved = typeof toolContext === "function" ? await toolContext(context) : toolContext;
  return resolved?.locale ?? "en";
}
/** Close when the batch before the current one and the current one itself both carry nothing new. */
function shouldClose(event: HookInvocation<"after_tool">, turn: Entry[]): boolean {
  const seen = new Set<string>();
  const fresh = batches(turn).map((group) => group.reduce((any, entry) => markFresh(entry, seen) || any, false));
  const currentInTurn = lastEntryIsToolResult(turn);
  const priorFresh = currentInTurn ? fresh.at(-2) : fresh.at(-1);
  if (priorFresh !== false) return false;
  if (currentInTurn && (fresh.at(-1) ?? false)) return false;
  return event.isError || plannedNothing(event.toolName, event.details) || seen.has(callKey(event.toolName, event.args));
}
/** A plan without a route is never new work: the model can always try it on another ref. */
function plannedNothing(toolName: string, details: unknown): boolean {
  return toolName === "plan_route" && plannedRoute(details) === undefined;
}
/** Register the key of a successful call; repeats, errors and plans without a route are never fresh. */
function markFresh(entry: Entry, seen: Set<string>): boolean {
  if (entry.type !== "message" || entry.message.role !== "toolResult" || entry.message.isError) return false;
  if (entry.message.toolName === "respond" || plannedNothing(entry.message.toolName, entry.message.details)) return false;
  const witness = ExecutionWitness.safeParse(readDetail(entry.message.details, "execution"));
  if (!witness.success) return true;
  const key = callKey(entry.message.toolName, witness.data.args);
  const fresh = !seen.has(key);
  seen.add(key);
  return fresh;
}
/** The current batch left committed results behind when the newest entry is one of its tool results. */
function lastEntryIsToolResult(turn: Entry[]): boolean {
  const last = [...turn].sort((left, right) => left.seq - right.seq).at(-1);
  return last?.type === "message" && last.message.role === "toolResult";
}
/** The committed result is a JSON value; read one field off it without trusting the shape. */
function readDetail(details: unknown, field: string): unknown {
  return typeof details === "object" && details !== null && field in details ? Reflect.get(details, field) : undefined;
}
function callKey(name: string, args: Record<string, unknown>): string {
  return `${name}:${stableJson(args)}`;
}
function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
}
/** Split the turn into per-assistant-message batches of tool results, newest last. */
function batches(turn: Entry[]): Entry[][] {
  const groups: Entry[][] = [];
  for (const entry of [...turn].sort((left, right) => left.seq - right.seq)) {
    if (entry.type === "message" && entry.message.role === "assistant") groups.push([]);
    if (groups.length === 0) continue;
    if (entry.type === "message" && entry.message.role === "toolResult") groups.at(-1)?.push(entry);
  }
  return groups.filter((group) => group.length > 0);
}
/** The closing answer shows the best work this turn produced: a route, else the search rows. */
function turnClosureAnswer(locale: string, turn: Entry[]): ChatResponseDataPart {
  const ordered = [...turn].sort((left, right) => right.seq - left.seq);
  const route = ordered.map(routeOf).find((parsed) => parsed !== undefined);
  if (route) return routeClosureAnswer(locale, route.itinerary);
  const search = ordered.map(searchOf).find((parsed) => parsed !== undefined);
  return search ? searchClosure(locale, search) : partialClosureAnswer(locale, []);
}
function routeOf(entry: Entry): RouteAnswer | undefined {
  if (entry.type !== "message" || entry.message.role !== "toolResult" || entry.message.isError) return undefined;
  return entry.message.toolName === "plan_route" ? plannedRoute(entry.message.details) : undefined;
}
/** A route has at least one stop; the pending, stale and empty outcomes of a plan have none. */
function plannedRoute(details: unknown): RouteAnswer | undefined {
  const parsed = RouteDetails.safeParse(details);
  return parsed.success && parsed.data.itinerary.point_count > 0 ? parsed.data : undefined;
}
function searchOf(entry: Entry): SearchAnswer | undefined {
  if (entry.type !== "message" || entry.message.role !== "toolResult" || entry.message.isError) return undefined;
  if (entry.message.toolName === "respond") return undefined;
  const parsed = SearchResultDetails.safeParse(entry.message.details);
  return parsed.success ? parsed.data : undefined;
}
/** The closing rule exists for partially synced work; a turn without any never force-closes. */
function sawPartialWork(turn: Entry[]): boolean {
  return [...turn].sort((left, right) => right.seq - left.seq).some((entry) => searchOf(entry)?.partial === true);
}
function searchClosure(locale: string, search: SearchAnswer): ChatResponseDataPart {
  return search.partial ? partialClosureAnswer(locale, search.rows) : foundClosureAnswer(locale, search.kind, search.rows);
}
