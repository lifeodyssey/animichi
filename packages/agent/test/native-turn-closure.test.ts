import test from "node:test";
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import type { Entry } from "@earendil-works/pi-agent-core/harness/session";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { fixture, pilgrimageHarnessFor } from "./native-tool-fixture.ts";

const POINT_A = { id: "point-a", name: "Station", bangumi_id: "123", screenshot_url: "", latitude: 35, longitude: 139 };
const POINT_B = { id: "point-b", name: "Shrine", bangumi_id: "456", screenshot_url: "", latitude: 35, longitude: 139 };
const spin = () => fauxAssistantMessage(fauxToolCall("search_bangumi", { bangumi_id: "123" }), { stopReason: "toolUse" });
const resolveSpin = () => fauxAssistantMessage([fauxToolCall("resolve_anime", { title: "Your Name" }), fauxToolCall("search_bangumi", { bangumi_id: "123" })], { stopReason: "toolUse" });

void test("repeating resolve and search together ends the turn within a few batches", async () => {
  let catalogSearches = 0;
  const { repo, session, toolContext } = await fixture((request) => {
    catalogSearches += new URL(request.url).pathname.endsWith("points-by-bangumi-id") ? 1 : 0;
    return Promise.resolve(new URL(request.url).pathname.endsWith("points-by-bangumi-id")
      ? Response.json({ rows: [POINT_A], synced_at: "2026-09-10", partial: true })
      : Response.json({ outcome: "resolved", match: { bangumi_id: "123", title: "Your Name" } }));
  });
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [resolveSpin(), resolveSpin(), resolveSpin(), resolveSpin()]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Your Name points?", undefined, BACKGROUND_CONTEXT);
  assert.equal(catalogSearches, 1);
  assert.equal(provider.state.callCount, 3);
  const closed = latestClosure(await session.findEntries({ type: "message" }, BACKGROUND_CONTEXT));
  assert.ok(closed !== undefined);
  assert.equal(closed.terminate, true);
  assert.match(closed.closure.message, /still syncing/i);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("repeating a mixed batch of partial and full searches ends the turn", async () => {
  const queried: string[] = [];
  const { repo, session, toolContext } = await fixture(async (request) => {
    const id = (JSON.parse(await request.text()) as { bangumi_id?: string }).bangumi_id;
    if (id) queried.push(id);
    return Promise.resolve(id === "456"
      ? Response.json({ rows: [POINT_B], synced_at: "2026-09-10" })
      : Response.json({ rows: [POINT_A], synced_at: "2026-09-10", partial: true }));
  });
  const mixedSpin = () => fauxAssistantMessage([fauxToolCall("search_bangumi", { bangumi_id: "123" }), fauxToolCall("search_bangumi", { bangumi_id: "456" })], { stopReason: "toolUse" });
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [mixedSpin(), mixedSpin(), mixedSpin(), mixedSpin()]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Both works", undefined, BACKGROUND_CONTEXT);
  assert.deepEqual(queried.sort(), ["123", "456"]);
  assert.equal(provider.state.callCount, 3);
  const closed = latestClosure(await session.findEntries({ type: "message" }, BACKGROUND_CONTEXT));
  assert.ok(closed !== undefined);
  assert.equal(closed.terminate, true);
  assert.equal(closed.closure.data?.results?.rows?.length, 1);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("responding with a route while a search is still syncing answers with the found spots instead of failing", async () => {
  const { repo, session, toolContext } = await fixture(() => Promise.resolve(Response.json({ rows: [POINT_A], synced_at: "2026-09-10", partial: true })));
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [spin(),
    fauxAssistantMessage(fauxToolCall("respond", { kind: "route", message: "Here is the route." }), { stopReason: "toolUse" })]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Route for Your Name", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 2);
  const answered = latestToolResult("respond", await session.findEntries({ type: "message" }, BACKGROUND_CONTEXT));
  assert.ok(answered !== undefined);
  assert.equal(answered.message.isError, false);
  assert.equal(answered.terminate, true);
  assert.match(String(answered.message.details?.message), /still syncing/i);
  assert.equal(answered.message.details?.data?.results?.rows?.length, 1);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("a repeated batch of search and route response ends the turn with the found spots", async () => {
  const { repo, session, toolContext } = await fixture(() => Promise.resolve(Response.json({ rows: [POINT_A], synced_at: "2026-09-10", partial: true })));
  const mixed = () => fauxAssistantMessage([fauxToolCall("search_bangumi", { bangumi_id: "123" }), fauxToolCall("respond", { kind: "route", message: "Here is the route." })], { stopReason: "toolUse" });
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [spin(), mixed(), mixed(), mixed()]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Route for Your Name", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 3);
  const answered = latestToolResult("respond", await session.findEntries({ type: "message" }, BACKGROUND_CONTEXT));
  assert.ok(answered !== undefined);
  assert.equal(answered.message.isError, false);
  assert.equal(answered.terminate, true);
  assert.match(String(answered.message.details?.message), /still syncing/i);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("a turn that never found a partial work keeps repeating plans without closing", async () => {
  const { repo, session, toolContext } = await fixture(() => Promise.reject(new Error("no catalog calls expected")));
  const planSpin = () => fauxAssistantMessage(fauxToolCall("plan_route", { search_result_ref: "missing" }), { stopReason: "toolUse" });
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [planSpin(), planSpin(), planSpin(), fauxAssistantMessage("Done.")]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Route", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 4);
  assert.equal(latestClosure(await session.findEntries({ type: "message" }, BACKGROUND_CONTEXT)), undefined);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("a fully synced work spinning on repeats never closes the turn or claims syncing", async () => {
  const { repo, session, toolContext } = await fixture(() => Promise.resolve(Response.json({ rows: [POINT_B], synced_at: "2026-09-10" })));
  const searchSpin = () => fauxAssistantMessage(fauxToolCall("search_bangumi", { bangumi_id: "456" }), { stopReason: "toolUse" });
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [searchSpin(), searchSpin(), searchSpin(), fauxAssistantMessage("Done.")]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Search", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 4);
  assert.equal(latestClosure(await session.findEntries({ type: "message" }, BACKGROUND_CONTEXT)), undefined);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("a clarification asked in an earlier turn can still be answered in a later turn", async () => {
  const candidates = [
    { id: "tokyo", label: "Tokyo", name: "Tokyo", lat: 35, lng: 139, kind: "city", source: "seed", effective_radius_m: 1200 },
    { id: "tokyo-2", label: "Other Tokyo", name: "Tokyo", lat: 36, lng: 138, kind: "city", source: "seed", effective_radius_m: 2400 },
  ];
  const { repo, session, toolContext } = await fixture(() => Promise.resolve(Response.json({ candidates })));
  const clarify = () => fauxAssistantMessage(fauxToolCall("respond", { kind: "clarify", reason: "place_ambiguity", message: "Which Tokyo?" }), { stopReason: "toolUse" });
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [
    fauxAssistantMessage(fauxToolCall("search_nearby", { location: "Tokyo" }), { stopReason: "toolUse" }), clarify(), clarify(),
  ]);
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  await lane.prompt("Find Tokyo", undefined, BACKGROUND_CONTEXT);
  await lane.prompt("The first one", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 3);
  const answers = (await session.findEntries({ type: "message" }, BACKGROUND_CONTEXT))
    .flatMap((entry) => entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolName === "respond" ? [entry.message] : []);
  assert.equal(answers.length, 2);
  for (const answer of answers) assert.equal(answer.isError, false);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("two identical searches in the same batch query the catalog once and both succeed", async () => {
  let catalogSearches = 0;
  const { repo, session, toolContext } = await fixture(() => {
    catalogSearches += 1;
    return Promise.resolve(Response.json({ rows: [POINT_A], synced_at: "2026-09-10" }));
  });
  const twinBatch = () => fauxAssistantMessage([fauxToolCall("search_bangumi", { bangumi_id: "123" }, { id: "first" }), fauxToolCall("search_bangumi", { bangumi_id: "123" }, { id: "second" })], { stopReason: "toolUse" });
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [twinBatch(), fauxAssistantMessage("Done.")]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Search", undefined, BACKGROUND_CONTEXT);
  assert.equal(catalogSearches, 1);
  assert.equal(provider.state.callCount, 2);
  const results = toolResults("search_bangumi", await session.findEntries({ type: "message", order: "asc" }, BACKGROUND_CONTEXT));
  assert.equal(results.length, 2);
  for (const result of results) assert.equal(result.message.isError, false);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("a failed in-flight search does not poison an identical sibling call", async () => {
  let catalogAttempts = 0;
  const { repo, session, toolContext } = await fixture(() => {
    catalogAttempts += 1;
    return catalogAttempts === 1 ? Promise.resolve(Response.json({ message: "upstream refused" }, { status: 400 }))
      : Promise.resolve(Response.json({ rows: [POINT_A], synced_at: "2026-09-10" }));
  });
  const twinBatch = () => fauxAssistantMessage([fauxToolCall("search_bangumi", { bangumi_id: "123" }, { id: "first" }), fauxToolCall("search_bangumi", { bangumi_id: "123" }, { id: "second" })], { stopReason: "toolUse" });
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [twinBatch(), fauxAssistantMessage("Done.")]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Search", undefined, BACKGROUND_CONTEXT);
  assert.equal(catalogAttempts, 2);
  const results = toolResults("search_bangumi", await session.findEntries({ type: "message", order: "asc" }, BACKGROUND_CONTEXT));
  assert.equal(results.filter((result) => result.message.isError).length, 1);
  assert.equal(results.filter((result) => !result.message.isError).length, 1);
  assert.equal(provider.state.callCount, 2);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

interface ClosurePayload { intent: string; message: string; data?: { results?: { rows?: unknown[] } } }
interface ToolResultMessage {
  isError: boolean;
  details?: { closure?: ClosurePayload; message?: string; intent?: string; data?: { results?: { rows?: unknown[] } } };
}
type ToolResultEntry = Extract<Entry, { type: "message" }> & {
  terminate?: boolean;
  message: Extract<Entry, { type: "message" }>["message"] & ToolResultMessage;
};
function toolResults(name: string, entries: readonly Entry[]): ToolResultEntry[] {
  return entries.flatMap((entry) => entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolName === name ? [entry as ToolResultEntry] : []);
}
function latestToolResult(name: string, entries: readonly Entry[]): ToolResultEntry | undefined {
  return toolResults(name, entries).at(-1);
}
function latestClosure(entries: readonly Entry[]): { terminate: boolean | undefined; closure: ClosurePayload } | undefined {
  const found = [...entries].reverse().flatMap((entry) => closureOf(entry).map((closure) => ({ terminate: (entry as { terminate?: boolean }).terminate, closure })));
  return found.at(0);
}
function closureOf(entry: Entry): ClosurePayload[] {
  if (entry.type !== "message" || entry.message.role !== "toolResult") return [];
  const closure = (entry.message.details as { closure?: ClosurePayload } | undefined)?.closure;
  return closure ? [closure] : [];
}
