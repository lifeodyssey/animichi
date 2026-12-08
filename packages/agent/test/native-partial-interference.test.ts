import test from "node:test";
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import type { Entry } from "@earendil-works/pi-agent-core/harness/session";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseFactory } from "@earendil-works/pi-ai";
import { fixture, pilgrimageHarnessFor } from "./native-tool-fixture.ts";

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

void test("pending plans with different pacing still end the turn with the partial spots", async () => {
  const { repo, session, toolContext } = await fixture(() => Promise.resolve(Response.json({ rows: [POINT_A], synced_at: "2026-09-10", partial: true })));
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [
    fauxAssistantMessage(fauxToolCall("search_bangumi", { bangumi_id: "123" }), { stopReason: "toolUse" }),
    planLatestSearch(),
    planLatestSearch("chill"),
    fauxAssistantMessage("Spinning."),
  ]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Route", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 3);
  const closed = latestClosure(await session.findEntries({ type: "message" }, BACKGROUND_CONTEXT));
  assert.ok(closed !== undefined);
  assert.equal(closed.terminate, true);
  assert.match(String(closed.closure.message), /still syncing/i);
  assert.equal(closed.closure.data?.results?.rows?.length, 1);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("plans that come back without a single stop end the turn with the found spots, not with a route", async () => {
  const { repo, session, toolContext } = await fixture(async (request) => {
    const body = await request.json() as Record<string, unknown>;
    if ("point_ids" in body) return Promise.resolve(Response.json({ ...ROUTE, ordered_points: [], point_count: 0 }));
    return Promise.resolve(Response.json(body.bangumi_id === "123"
      ? { rows: [POINT_A], synced_at: "2026-09-10", partial: true } : { rows: [POINT_B], synced_at: "2026-09-10" }));
  });
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [
    fauxAssistantMessage(fauxToolCall("search_bangumi", { bangumi_id: "123" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("search_bangumi", { bangumi_id: "456" }), { stopReason: "toolUse" }),
    planLatestSearch(),
    planLatestSearch("chill"),
    fauxAssistantMessage("Spinning."),
  ]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Route both", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 4);
  const closed = latestClosure(await session.findEntries({ type: "message" }, BACKGROUND_CONTEXT));
  assert.equal(closed?.terminate, true);
  assert.equal(closed.closure.data?.results?.rows?.length, 2);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("repeating a fully synced search together with its route ends the turn with that route", async () => {
  const { repo, session, toolContext } = await fixture(async (request) => {
    const body = await request.json() as Record<string, unknown>;
    if ("point_ids" in body) return Promise.resolve(Response.json(ROUTE));
    return Promise.resolve(Response.json(body.bangumi_id === "123"
      ? { rows: [POINT_A], synced_at: "2026-09-10", partial: true } : { rows: [POINT_B], synced_at: "2026-09-10" }));
  });
  const searchFull = fauxToolCall("search_bangumi", { bangumi_id: "456" });
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [
    fauxAssistantMessage(fauxToolCall("search_bangumi", { bangumi_id: "123" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(searchFull, { stopReason: "toolUse" }),
    planLatestSearch(undefined, searchFull),
    planLatestSearch(undefined, searchFull),
    planLatestSearch(undefined, searchFull),
    fauxAssistantMessage("Spinning."),
  ]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Route both", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 5);
  const closed = latestClosure(await session.findEntries({ type: "message" }, BACKGROUND_CONTEXT));
  assert.equal(closed?.terminate, true);
  assert.match(String(closed.closure.message), /Here is the planned route/);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("answering with a route too early shows the spots of every work searched, not only the syncing one", async () => {
  const { repo, session, toolContext } = await fixture(async (request) => {
    const body = await request.json() as Record<string, unknown>;
    return Promise.resolve(Response.json(body.bangumi_id === "123"
      ? { rows: [POINT_A], synced_at: "2026-09-10", partial: true } : { rows: [POINT_B], synced_at: "2026-09-10" }));
  });
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [
    fauxAssistantMessage(fauxToolCall("search_bangumi", { bangumi_id: "456" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("search_bangumi", { bangumi_id: "123" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("respond", { kind: "route", message: "Here is the route." }), { stopReason: "toolUse" }),
  ]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Route both", undefined, BACKGROUND_CONTEXT);
  assert.equal(provider.state.callCount, 3);
  const [answer] = await session.findEntries({ type: "message", order: "desc", limit: 1 }, BACKGROUND_CONTEXT);
  assert.ok(answer?.type === "message" && answer.message.role === "toolResult");
  const details = answer.message.details as ClosurePayload;
  assert.match(String(details.message), /some of these works are still syncing/i);
  assert.equal(details.data?.results?.rows?.length, 2);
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
function planLatestSearch(pacing?: "chill", ...alongside: ReturnType<typeof fauxToolCall>[]): FauxResponseFactory {
  return ({ messages }) => {
    const latest = [...messages].reverse().find((message) => message.role === "toolResult" && message.toolName === "search_bangumi" && !message.isError);
    if (latest?.role !== "toolResult") throw new Error("the scripted plan has no search to read");
    const text = latest.content.flatMap((part) => part.type === "text" ? [part.text] : []).join("");
    const parsed = JSON.parse(text) as { result_ref?: string };
    if (!parsed.result_ref) throw new Error("the scripted plan has no result_ref to read");
    const args: Record<string, string> = { search_result_ref: parsed.result_ref };
    if (pacing) args.pacing = pacing;
    return fauxAssistantMessage([...alongside, fauxToolCall("plan_route", args)], { stopReason: "toolUse" });
  };
}

function countClosures(entries: readonly Entry[]): number {
  return entries.filter((entry) => entry.type === "message" && entry.message.role === "toolResult" && (entry.message.details as { closure?: unknown }).closure).length;
}

interface ClosurePayload { message?: string; data?: { results?: { rows?: unknown[] } } }
function latestClosure(entries: readonly Entry[]): { terminate: boolean | undefined; closure: ClosurePayload } | undefined {
  for (const entry of [...entries].reverse()) {
    if (entry.type !== "message" || entry.message.role !== "toolResult") continue;
    const closure = (entry.message.details as { closure?: ClosurePayload } | undefined)?.closure;
    if (closure) return { terminate: (entry as { terminate?: boolean }).terminate, closure };
  }
  return undefined;
}
