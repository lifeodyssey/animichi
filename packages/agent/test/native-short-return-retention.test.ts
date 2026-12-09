import assert from "node:assert/strict";
import test from "node:test";
import { getOrThrow, type AgentMessage } from "@earendil-works/pi-agent-core";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-agent-core/harness/context";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import type { Session } from "@earendil-works/pi-agent-core/harness/session";
import type { PilgrimageToolContext } from "@animichi/agent/tools";
import { createPilgrimageHarness } from "@animichi/agent/harness";
import { z } from "zod";
import { fixture } from "./native-tool-fixture.ts";

/** System under test: which names a lookup leaves in the status the model reads once its result is compacted away. */
type ToolCall = ReturnType<typeof fauxToolCall>;
const SPOT = { id: "spot", name: "Spot", bangumi_id: "1", screenshot_url: "", latitude: 35, longitude: 139 };
const place = (label: string) => ({ id: label, label, name: label, lat: 35, lng: 139, kind: "city", source: "seed" });
const resolve = (title: string) => fauxToolCall("resolve_anime", { title });
const nearby = (location: string) => fauxToolCall("search_nearby", { location });

/** Every title resolves to itself, so only a name the status retained can tell the earlier works apart. */
async function resolvesEveryTitle(request: Request) {
  const { query } = z.object({ query: z.string() }).parse(await request.json());
  return Response.json({ outcome: "resolved", match: { bangumi_id: query, title: query } });
}
const answers = (body: object) => () => Promise.resolve(Response.json(body));
/** One place named, then the spots around it. */
const oneCityWith = (rows: object[]) => async (request: Request) => Response.json(
  "query" in (await request.json() as object) ? { candidates: [place("The city")] } : { rows, synced_at: "2026-09-10" });

function statusText(messages: readonly AgentMessage[]) {
  return messages.flatMap((message) => message.role === "user" && typeof message.content === "string"
    && message.content.startsWith("<agent_status>\n") ? [message.content] : []).join("\n");
}

async function scriptedHarness(session: Session, toolContext: PilgrimageToolContext, lookups: ToolCall[]) {
  const provider = fauxProvider();
  provider.setResponses([...lookups.flatMap((lookup) => [fauxAssistantMessage(lookup, { stopReason: "toolUse" }), fauxAssistantMessage("Looked up.")]),
    fauxAssistantMessage("A compact summary."), fauxAssistantMessage("A refined compact summary."), fauxAssistantMessage("After.")]);
  const models = createModels();
  models.setProvider(provider.provider);
  return (await createPilgrimageHarness({ session, toolContext, models, model: provider.getModel(),
    compaction: { enabled: false, reserveTokens: 1024, keepRecentTokens: 1 } }, context)).harness;
}

async function lookupDetails(session: Session) {
  const entries = await session.findEntries({ type: "message", order: "asc" }, context);
  return entries.flatMap((entry) => entry.type === "message" && entry.message.role === "toolResult" ? [entry.message.details as Record<string, unknown>] : []);
}

/** One lookup a turn, then a native compaction, then one more question: the status it is asked with. */
async function statusAfterCompaction(catalog: (request: Request) => Promise<Response>, ...lookups: ToolCall[]) {
  const { repo, session, toolContext } = await fixture(catalog);
  const harness = await scriptedHarness(session, toolContext, lookups);
  const statuses: string[] = [];
  harness.hooks.on("transform_context", ({ messages }) => { statuses.push(statusText(messages)); return undefined; });
  try {
    const lane = await harness.lane("main", context);
    for (const lookup of lookups) getOrThrow(await lane.prompt(`Look up ${lookup.id}`, undefined, context));
    getOrThrow(await lane.compact({}, context));
    getOrThrow(await lane.prompt("Follow up", undefined, context));
    return { status: statuses.at(-1) ?? "", details: await lookupDetails(session) };
  } finally { await harness.close(context); await repo.close(context); }
}

void test("short resolve returns keep every earlier title in the status after a native compaction", async () => {
  const { status, details } = await statusAfterCompaction(resolvesEveryTitle, resolve("First title"), resolve("Second title"), resolve("Third title"));
  assert.deepEqual(details.map((result) => result.frozenSummary), [undefined, undefined, undefined]);
  assert.match(status, /earlier resolve_anime call: 「First title」/);
  assert.match(status, /earlier resolve_anime call: 「Second title」/);
});

void test("a short ambiguous nearby return keeps its location in the status after a native compaction", async () => {
  const { status, details } = await statusAfterCompaction(answers({ candidates: [place("alpha"), place("beta")] }), nearby("The real location"));
  assert.deepEqual(details.map((result) => result.frozenSummary), [undefined]);
  assert.match(status, /earlier search_nearby call: 「The real location」/);
});

void test("a nearby search that found spots keeps its location", async () => {
  const { status } = await statusAfterCompaction(oneCityWith([SPOT]), nearby("The city"));
  assert.match(status, /earlier search_nearby call: 「The city」/);
});

void test("a title the catalog does not know is not retained", async () => {
  const { status, details } = await statusAfterCompaction(answers({ outcome: "not_found", reason: "anime_not_found" }), resolve("Unknown title"));
  assert.deepEqual(details.map((result) => result.outcome), ["not_found"]);
  assert.doesNotMatch(status, /Unknown title/);
});

void test("a place nobody knows is not retained", async () => {
  const { status, details } = await statusAfterCompaction(answers({ candidates: [] }), nearby("Unknown place"));
  assert.deepEqual(details.map((result) => result.reason), ["unknown_place"]);
  assert.doesNotMatch(status, /Unknown place/);
});

void test("a nearby search without a single spot is not retained", async () => {
  const { status, details } = await statusAfterCompaction(oneCityWith([]), nearby("The city"));
  assert.deepEqual(details.map((result) => result.rows), [[]]);
  assert.doesNotMatch(status, /The city/);
});

void test("a title asked while the upstream is unavailable is not retained", async () => {
  const { status } = await statusAfterCompaction(answers({ outcome: "upstream_unavailable", provider: "bangumi" }), resolve("Unchecked title"));
  assert.doesNotMatch(status, /Unchecked title/);
});

void test("a lookup that fails is not retained", async () => {
  const { status, details } = await statusAfterCompaction(() => Promise.reject(new Error("Catalog failure")), resolve("Lost title"));
  assert.deepEqual(details.map((result) => result.executedFacts), [undefined]);
  assert.doesNotMatch(status, /Lost title/);
});

void test("a successful call without a name to keep retains nothing", async () => {
  const { details } = await statusAfterCompaction(answers({ rows: [SPOT], synced_at: "2026-09-10" }), fauxToolCall("search_bangumi", { bangumi_id: "1" }));
  assert.deepEqual(details.map((result) => result.executedFacts), [undefined]);
});

void test("a work that is still syncing keeps the title it was resolved by", async () => {
  const catalog = async (request: Request) => "query" in (await request.clone().json() as object) ? resolvesEveryTitle(request)
    : Response.json({ rows: [SPOT], synced_at: "2026-09-10", partial: true });
  const { status } = await statusAfterCompaction(catalog, resolve("Syncing title"), fauxToolCall("search_bangumi", { bangumi_id: "1" }), resolve("Later title"));
  assert.match(status, /earlier resolve_anime call: 「Syncing title」/);
});
