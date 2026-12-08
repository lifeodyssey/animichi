import test from "node:test";
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { searchBangumi, readSearchResult } from "@animichi/agent/tools";
import { fixture, harnessFor, pilgrimageHarnessFor } from "./native-tool-fixture.ts";

const POINT = { id: "point-1", name: "Station", bangumi_id: "123", screenshot_url: "", latitude: 35, longitude: 139 };
const searchTurn = () => fauxAssistantMessage(fauxToolCall("search_bangumi", { bangumi_id: "123" }), { stopReason: "toolUse" });

void test("native search reserves the result entry id and commits the complete catalog payload", async () => {
  const { repo, session, toolContext } = await fixture(() => Promise.resolve(Response.json({ rows: [], synced_at: "2026-09-10" })));
  const ids: string[] = [];
  toolContext.reserveToolUsage = (id) => { ids.push(id); return Promise.resolve(); };
  const { harness } = await harnessFor(toolContext, [fauxAssistantMessage(fauxToolCall("search_bangumi", { bangumi_id: "123" }), { stopReason: "toolUse" }), fauxAssistantMessage("No points.")], [searchBangumi]);
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  await lane.prompt("Search", undefined, BACKGROUND_CONTEXT);
  assert.equal(ids.length, 1);
  const ref = ids[0];
  assert.ok(ref);
  const entry = await session.getEntry(ref, BACKGROUND_CONTEXT);
  assert.equal(entry?.type, "message");
  assert.deepEqual(await readSearchResult(session, "main", ref, BACKGROUND_CONTEXT), { kind: "bangumi", anime_id: "123", rows: [], partial: false });
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("an identical same-turn search replays the committed result without re-querying the catalog", async () => {
  let catalogSearches = 0;
  const { repo, session, toolContext } = await fixture(() => {
    catalogSearches += 1;
    return Promise.resolve(Response.json({ rows: [POINT], synced_at: "2026-09-10" }));
  });
  const { harness, provider } = await pilgrimageHarnessFor(toolContext, [searchTurn(), searchTurn(), searchTurn(), fauxAssistantMessage("Done.")]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Search twice", undefined, BACKGROUND_CONTEXT);
  assert.equal(catalogSearches, 1);
  assert.equal(provider.state.callCount, 4);
  const results = (await session.findEntries({ type: "message", order: "asc" }, BACKGROUND_CONTEXT))
    .filter((entry) => entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolName === "search_bangumi" && !entry.message.isError);
  assert.equal(results.length, 3);
  assert.equal(resultRef(results[1]), results[0]?.id);
  assert.equal(resultRef(results[2]), results[0]?.id);
  assert.equal((results[1] as { terminate?: boolean }).terminate, undefined);
  assert.equal((results[2] as { terminate?: boolean }).terminate, undefined);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("native search keeps a sync in progress with no point yet as an empty, partial result", async () => {
  const { repo, session, toolContext } = await fixture(() => Promise.resolve(Response.json({ rows: [], partial: true, synced_at: "2026-09-10" })));
  const ids: string[] = [];
  toolContext.reserveToolUsage = (id) => { ids.push(id); return Promise.resolve(); };
  const { harness } = await harnessFor(toolContext, [fauxAssistantMessage(fauxToolCall("search_bangumi", { bangumi_id: "123" }), { stopReason: "toolUse" }), fauxAssistantMessage("Still syncing.")], [searchBangumi]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Search", undefined, BACKGROUND_CONTEXT);
  const ref = ids[0];
  assert.ok(ref);
  assert.deepEqual(await readSearchResult(session, "main", ref, BACKGROUND_CONTEXT), { kind: "bangumi", anime_id: "123", rows: [], partial: true });
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

void test("a failed search attempt never blocks a real retry", async () => {
  let catalogAttempts = 0;
  const { repo, session, toolContext } = await fixture(() => {
    catalogAttempts += 1;
    return catalogAttempts === 1 ? Promise.resolve(Response.json({ message: "upstream refused" }, { status: 400 }))
      : Promise.resolve(Response.json({ rows: [POINT], synced_at: "2026-09-10" }));
  });
  const { harness } = await harnessFor(toolContext, [searchTurn(), searchTurn(), fauxAssistantMessage("Done.")], [searchBangumi]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Search twice", undefined, BACKGROUND_CONTEXT);
  assert.equal(catalogAttempts, 2);
  const results = (await session.findEntries({ type: "message", order: "asc" }, BACKGROUND_CONTEXT))
    .filter((entry) => entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolName === "search_bangumi");
  const first = results[0]; const second = results[1];
  assert.ok(first?.type === "message" && first.message.role === "toolResult" && first.message.isError);
  assert.ok(second?.type === "message" && second.message.role === "toolResult" && !second.message.isError);
  assert.equal(resultRef(second), second.id);
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});

function resultRef(entry: unknown): string | undefined {
  if (typeof entry !== "object" || entry === null || !("message" in entry)) return undefined;
  const message = (entry as { message: { content?: { type: string; text?: string }[] } }).message;
  const text = (message.content ?? []).flatMap((part) => part.type === "text" ? [part.text ?? ""] : []).join("");
  return (JSON.parse(text) as { result_ref?: string }).result_ref;
}

void test("native search checks current authorization before the catalog effect", async () => {
  let calls = 0;
  const { repo, session, toolContext } = await fixture(() => { calls += 1; return Promise.resolve(Response.json({})); });
  toolContext.assertAuthorized = () => Promise.reject(new Error("authorization revoked"));
  const { harness } = await harnessFor(toolContext, [fauxAssistantMessage(fauxToolCall("search_bangumi", { bangumi_id: "123" }), { stopReason: "toolUse" }), fauxAssistantMessage("Access denied.")], [searchBangumi]);
  await (await harness.lane("main", BACKGROUND_CONTEXT)).prompt("Search", undefined, BACKGROUND_CONTEXT);
  assert.equal(calls, 0);
  const entries = await session.findEntries({ type: "message" }, BACKGROUND_CONTEXT);
  assert.ok(entries.some((entry) => entry.type === "message" && entry.message.role === "toolResult" && entry.message.isError));
  await harness.close(BACKGROUND_CONTEXT);
  await repo.close(BACKGROUND_CONTEXT);
});
