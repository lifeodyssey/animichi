import test from "node:test";
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import type { Entry } from "@earendil-works/pi-agent-core/harness/session";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai";
import { fixture, pilgrimageHarnessFor } from "./native-tool-fixture.ts";

const POINT = { id: "point-1", name: "Station", bangumi_id: "123", screenshot_url: "", latitude: 35, longitude: 139 };
const searchSpin = () => fauxAssistantMessage(fauxToolCall("search_bangumi", { bangumi_id: "123" }), { stopReason: "toolUse" });

void test("repeating a partial search ends the turn with the found spots and a not-ready sentence", async () => {
  let catalogSearches = 0;
  const { repo, session, toolContext } = await fixture(() => {
    catalogSearches += 1;
    return Promise.resolve(Response.json({ rows: [POINT], synced_at: "2026-09-10", partial: true }));
  });
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [searchSpin(), searchSpin(), searchSpin(), fauxAssistantMessage("Spinning.")]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Points?", undefined, BACKGROUND_CONTEXT);
  assert.equal(catalogSearches, 1);
  assert.equal(provider.state.callCount, 3);
  const closed = latestClosure(await session.findEntries({ type: "message" }, BACKGROUND_CONTEXT));
  assert.ok(closed !== undefined);
  assert.equal(closed.terminate, true);
  assert.match(closed.closure.message, /still syncing/i);
  assert.equal(closed.closure.intent, "search_bangumi");
  assert.equal(closed.closure.data?.results?.rows?.length, 1);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("repeating a pending route ends the turn with the partial spots instead of returning pending_sync forever", async () => {
  const { repo, session, toolContext } = await fixture(() => Promise.resolve(Response.json({ rows: [POINT], synced_at: "2026-09-10", partial: true })));
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [searchSpin(), planLatestSearch(), planLatestSearch(), planLatestSearch(), fauxAssistantMessage("Spinning.")]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Route", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 3);
  const closed = latestClosure(await session.findEntries({ type: "message" }, BACKGROUND_CONTEXT));
  assert.ok(closed !== undefined);
  assert.equal(closed.terminate, true);
  assert.match(closed.closure.message, /still syncing/i);
  assert.equal(closed.closure.data?.results?.rows?.length, 1);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

/** Every repeat of the search hands the model another ref, so each plan reads as a call nobody made before. */
void test("repeating a search together with a pending route on its newest ref ends the turn with the partial spots", async () => {
  const { repo, session, toolContext } = await fixture(() => Promise.resolve(Response.json({ rows: [POINT], synced_at: "2026-09-10", partial: true })));
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [searchSpin(), searchAndPlanLatest(), searchAndPlanLatest(), searchAndPlanLatest(), fauxAssistantMessage("Spinning.")]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Route", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 3);
  const closed = latestClosure(await session.findEntries({ type: "message" }, BACKGROUND_CONTEXT));
  assert.ok(closed !== undefined);
  assert.equal(closed.terminate, true);
  assert.match(closed.closure.message, /still syncing/i);
  assert.equal(closed.closure.data?.results?.rows?.length, 1);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("repeating a search together with a route on a ref the model invents ends the turn with the partial spots", async () => {
  const { repo, session, toolContext } = await fixture(() => Promise.resolve(Response.json({ rows: [POINT], synced_at: "2026-09-10", partial: true })));
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [searchSpin(), searchAndPlan("invented-1"), searchAndPlan("invented-2"), searchAndPlan("invented-3"), fauxAssistantMessage("Spinning.")]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Route", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 3);
  const closed = latestClosure(await session.findEntries({ type: "message" }, BACKGROUND_CONTEXT));
  assert.ok(closed !== undefined);
  assert.equal(closed.terminate, true);
  assert.match(closed.closure.message, /still syncing/i);
  assert.equal(closed.closure.data?.results?.rows?.length, 1);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("a partial search with no spots ends the turn asking the visitor to come back later", async () => {
  const { repo, session, toolContext } = await fixture(() => Promise.resolve(Response.json({ rows: [], synced_at: "2026-09-10", partial: true })));
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [searchSpin(), searchSpin(), searchSpin(), fauxAssistantMessage("Spinning.")]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Points?", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 3);
  const closed = latestClosure(await session.findEntries({ type: "message" }, BACKGROUND_CONTEXT));
  assert.ok(closed !== undefined);
  assert.equal(closed.terminate, true);
  assert.equal(closed.closure.intent, "general_qa");
  assert.match(closed.closure.message, /try again later/i);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("the closing sentence follows the session locale", async () => {
  const { repo, session, toolContext } = await fixture(() => Promise.resolve(Response.json({ rows: [POINT], synced_at: "2026-09-10", partial: true })));
  toolContext.locale = "ja";
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [searchSpin(), searchSpin(), searchSpin(), fauxAssistantMessage("Spinning.")]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Points?", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 3);
  const closed = latestClosure(await session.findEntries({ type: "message" }, BACKGROUND_CONTEXT));
  assert.ok(closed !== undefined);
  assert.match(closed.closure.message, /同期中/);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

interface ClosurePayload { intent: string; message: string; data?: { results?: { rows?: unknown[] } } }
const planCall = (ref: string) => fauxToolCall("plan_route", { search_result_ref: ref });
const searchAndPlan = (ref: string) => fauxAssistantMessage([fauxToolCall("search_bangumi", { bangumi_id: "123" }), planCall(ref)], { stopReason: "toolUse" });
const searchAndPlanLatest = (): FauxResponseFactory => ({ messages }) => searchAndPlan(latestSearchRef(messages));
const planLatestSearch = (): FauxResponseFactory => ({ messages }) => fauxAssistantMessage(planCall(latestSearchRef(messages)), { stopReason: "toolUse" });
/** The scripted model replays the ref of the newest committed search, like a real model reading tool output. */
function latestSearchRef(messages: Parameters<FauxResponseFactory>[0]["messages"]): string {
  const latest = [...messages].reverse().find((message) => message.role === "toolResult" && message.toolName === "search_bangumi" && !message.isError);
  if (latest?.role !== "toolResult") throw new Error("the scripted plan has no search to read");
  const text = latest.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("");
  const ref = (JSON.parse(text) as { result_ref?: string }).result_ref;
  if (!ref) throw new Error("the scripted plan has no result_ref to read");
  return ref;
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
