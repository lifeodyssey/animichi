import test from "node:test";
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import type { Entry } from "@earendil-works/pi-agent-core/harness/session";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { planRoute } from "@animichi/agent/tools";
import { fixture, harnessFor, pilgrimageHarnessFor } from "./native-tool-fixture.ts";

const POINT = { id: "point-1", name: "Station", bangumi_id: "123", screenshot_url: "", latitude: 35, longitude: 139 };
const searchSpin = () => fauxAssistantMessage(fauxToolCall("search_bangumi", { bangumi_id: "123" }), { stopReason: "toolUse" });

void test("repeating a partial search ends the turn with the found spots and a not-ready sentence", async () => {
  let catalogSearches = 0;
  const { repo, toolContext } = await fixture(() => {
    catalogSearches += 1;
    return Promise.resolve(Response.json({ rows: [POINT], synced_at: "2026-09-10", partial: true }));
  });
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [searchSpin(), searchSpin(), searchSpin(), fauxAssistantMessage("Spinning.")]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Points?", undefined, BACKGROUND_CONTEXT);
  assert.equal(catalogSearches, 1);
  assert.equal(provider.state.callCount, 2);
  const closed = latestClosure(await toolContext.session.findEntries({ type: "message" }, BACKGROUND_CONTEXT));
  assert.ok(closed !== undefined);
  assert.equal(closed.terminate, true);
  assert.match(closed.closure.message, /still syncing/i);
  assert.equal(closed.closure.intent, "search_bangumi");
  assert.equal(closed.closure.data?.results?.rows?.length, 1);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("repeating a pending route ends the turn instead of returning pending_sync forever", async () => {
  const { repo, session, toolContext } = await fixture(() => Promise.reject(new Error("no catalog calls expected")));
  const branch = await session.createBranch("main", null, BACKGROUND_CONTEXT);
  const ref = await branch.appendMessage({ role: "toolResult", toolCallId: "first", toolName: "search_bangumi", timestamp: 0,
    isError: false, content: [{ type: "text", text: "Stored points" }],
    details: { kind: "bangumi", anime_id: "123", rows: [POINT], partial: true } }, BACKGROUND_CONTEXT);
  const plan = () => fauxAssistantMessage(fauxToolCall("plan_route", { search_result_ref: ref }), { stopReason: "toolUse" });
  const { harness, provider } = await harnessFor(toolContext, [plan(), plan(), fauxAssistantMessage("Spinning.")], [planRoute]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Route", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 2);
  const closed = latestClosure(await session.findEntries({ type: "message" }, BACKGROUND_CONTEXT));
  assert.ok(closed !== undefined);
  assert.equal(closed.terminate, true);
  assert.match(closed.closure.message, /still syncing/i);
  assert.equal(closed.closure.data?.results?.rows?.length, 1);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("a partial search with no spots ends the turn asking the visitor to come back later", async () => {
  const { repo, toolContext } = await fixture(() => Promise.resolve(Response.json({ rows: [], synced_at: "2026-09-10", partial: true })));
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [searchSpin(), searchSpin(), fauxAssistantMessage("Spinning.")]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Points?", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 2);
  const closed = latestClosure(await toolContext.session.findEntries({ type: "message" }, BACKGROUND_CONTEXT));
  assert.ok(closed !== undefined);
  assert.equal(closed.terminate, true);
  assert.equal(closed.closure.intent, "general_qa");
  assert.match(closed.closure.message, /try again later/i);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("the closing sentence follows the session locale", async () => {
  const { repo, toolContext } = await fixture(() => Promise.resolve(Response.json({ rows: [POINT], synced_at: "2026-09-10", partial: true })));
  toolContext.locale = "ja";
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [searchSpin(), searchSpin(), fauxAssistantMessage("Spinning.")]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Points?", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 2);
  const closed = latestClosure(await toolContext.session.findEntries({ type: "message" }, BACKGROUND_CONTEXT));
  assert.ok(closed !== undefined);
  assert.match(closed.closure.message, /同期中/);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

interface ClosurePayload { intent: string; message: string; data?: { results?: { rows?: unknown[] } } }

function latestClosure(entries: readonly Entry[]): { terminate: boolean | undefined; closure: ClosurePayload } | undefined {
  const found = [...entries].reverse().flatMap((entry) => closureOf(entry).map((closure) => ({ terminate: (entry as { terminate?: boolean }).terminate, closure })));
  return found.at(0);
}

function closureOf(entry: Entry): ClosurePayload[] {
  if (entry.type !== "message" || entry.message.role !== "toolResult") return [];
  const closure = (entry.message.details as { closure?: ClosurePayload } | undefined)?.closure;
  return closure ? [closure] : [];
}
