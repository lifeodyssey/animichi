import test from "node:test";
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import type { Entry } from "@earendil-works/pi-agent-core/harness/session";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai";
import { planRoute } from "@animichi/agent/tools";
import { fixture, harnessFor, pilgrimageHarnessFor } from "./native-tool-fixture.ts";

const POINT_A = { id: "point-a", name: "Shrine", bangumi_id: "123", screenshot_url: "", latitude: 35, longitude: 139 };
const POINT_B = { id: "point-b", name: "Station", bangumi_id: "456", screenshot_url: "", latitude: 36, longitude: 140 };
const ROUTE = { ordered_points: [POINT_B], point_count: 1, timed_itinerary: { stops: [], legs: [], total_minutes: 10, total_distance_m: 0, pacing: "normal" } };

void test("a partially synced work never blocks routing for a fully synced one", async () => {
  const { repo, toolContext } = await fixture(async (request) => {
    const body = await request.json() as Record<string, unknown>;
    if ("bangumi_id" in body) return Promise.resolve(Response.json(body.bangumi_id === "123"
      ? { rows: [POINT_A], synced_at: "2026-09-10", partial: true } : { rows: [POINT_B], synced_at: "2026-09-10" }));
    return Promise.resolve(Response.json(ROUTE));
  });
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [
    fauxAssistantMessage(fauxToolCall("search_bangumi", { bangumi_id: "123" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("search_bangumi", { bangumi_id: "456" }), { stopReason: "toolUse" }),
    planLatestSearch(),
    fauxAssistantMessage(fauxToolCall("respond", { kind: "route", message: "Here is the route." }), { stopReason: "toolUse" }),
  ]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Route both", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 4);
  const entries = await toolContext.session.findEntries({ type: "message" }, BACKGROUND_CONTEXT);
  assert.equal(countClosures(entries), 0);
  assert.ok(entries.some((entry) => entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolName === "respond" && !entry.message.isError && entry.terminate === true));
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("a fully synced work still re-plans with different pacing and answers normally", async () => {
  const plans: unknown[] = [];
  const { repo, toolContext } = await fixture(async (request) => {
    const body = await request.json() as Record<string, unknown>;
    if ("point_ids" in body) { plans.push(body); return Promise.resolve(Response.json(ROUTE)); }
    return Promise.resolve(Response.json({ rows: [POINT_B], synced_at: "2026-09-10" }));
  });
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [
    fauxAssistantMessage(fauxToolCall("search_bangumi", { bangumi_id: "456" }), { stopReason: "toolUse" }),
    planLatestSearch(),
    planLatestSearch("chill"),
    fauxAssistantMessage(fauxToolCall("respond", { kind: "route", message: "Here is the route." }), { stopReason: "toolUse" }),
  ]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Route it twice", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 4);
  assert.deepEqual(plans.map((plan) => (plan as { pacing?: string }).pacing), [undefined, "chill"]);
  const entries = await toolContext.session.findEntries({ type: "message" }, BACKGROUND_CONTEXT);
  assert.equal(countClosures(entries), 0);
  assert.ok(entries.some((entry) => entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolName === "respond" && !entry.message.isError));
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("pending routes only close when the same reference and pacing repeat", async () => {
  const { repo, session, toolContext } = await fixture(() => Promise.reject(new Error("no catalog calls expected")));
  const branch = await session.createBranch("main", null, BACKGROUND_CONTEXT);
  const ref = await branch.appendMessage({ role: "toolResult", toolCallId: "first", toolName: "search_bangumi", timestamp: 0,
    isError: false, content: [{ type: "text", text: "Stored points" }],
    details: { kind: "bangumi", anime_id: "123", rows: [POINT_A], partial: true } }, BACKGROUND_CONTEXT);
  const plan = (pacing: string) => fauxAssistantMessage(fauxToolCall("plan_route", { search_result_ref: ref, pacing }), { stopReason: "toolUse" });
  const { harness, provider } = await harnessFor(toolContext, [plan("normal"), plan("chill"), fauxAssistantMessage("Done.")], [planRoute]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Route", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 3);
  const entries = await session.findEntries({ type: "message" }, BACKGROUND_CONTEXT);
  assert.equal(countClosures(entries), 0);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("an obedient model still answers a partial search through respond", async () => {
  const { repo, toolContext } = await fixture(() => Promise.resolve(Response.json({ rows: [POINT_A], synced_at: "2026-09-10", partial: true })));
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [
    fauxAssistantMessage(fauxToolCall("search_bangumi", { bangumi_id: "123" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("respond", { kind: "search", message: "Here is what is synced so far." }), { stopReason: "toolUse" }),
  ]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Points?", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 2);
  const entries = await toolContext.session.findEntries({ type: "message" }, BACKGROUND_CONTEXT);
  assert.equal(countClosures(entries), 0);
  assert.ok(entries.some((entry) => entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolName === "respond" && !entry.message.isError && entry.terminate === true));
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

/** The scripted model replays the ref of the newest committed search, like a real model reading tool output. */
function planLatestSearch(pacing?: "chill"): FauxResponseFactory {
  return ({ messages }) => {
    const latest = [...messages].reverse().find((message) => message.role === "toolResult" && message.toolName === "search_bangumi" && !message.isError);
    if (latest?.role !== "toolResult") throw new Error("the scripted plan has no search to read");
    const text = latest.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("");
    const parsed = JSON.parse(text) as { result_ref?: string };
    if (!parsed.result_ref) throw new Error("the scripted plan has no result_ref to read");
    const args: Record<string, string> = { search_result_ref: parsed.result_ref };
    if (pacing) args.pacing = pacing;
    return fauxAssistantMessage(fauxToolCall("plan_route", args), { stopReason: "toolUse" });
  };
}

function countClosures(entries: readonly Entry[]): number {
  return entries.filter((entry) => entry.type === "message" && entry.message.role === "toolResult" && (entry.message.details as { closure?: unknown }).closure).length;
}
