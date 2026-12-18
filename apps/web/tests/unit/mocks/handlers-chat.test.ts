/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createMockHandlers } from "../../../src/mocks/handlers";
import { MOCK_CONVERSATION_ID } from "../../../src/mocks/data";
import { resetMockSessionMemory } from "../../../src/lib/dev-mock-session-storage";
import { server } from "../../msw/node";
import { itineraryOf, post, query, resultsOf, settled, toolOutput, twoTurn } from "./chat-handler-helpers";

beforeEach(() => {
  resetMockSessionMemory();
  globalThis.sessionStorage.clear();
});

describe("mock chat search streaming", () => {
  it("streams a search turn with local rich rows", async () => {
    server.use(...createMockHandlers());
    const response = await post(query("宇治の聖地を探す"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(response.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
    expect(response.headers.get("x-session-id")).toBe(MOCK_CONVERSATION_ID);
    expect(response.headers.get("x-operation-id")).toMatch(/^op-/u);
    const text = await response.text(), envelope = settled(text);
    expect(envelope.intent).toBe("search_bangumi");
    expect(resultsOf(envelope)).toMatchObject({ bangumi_id: "12345", row_count: 5 });
    expect(resultsOf(envelope)?.rows?.[0]?.screenshot_url).toContain("/images/");
    expect(toolOutput(text, "search_bangumi")?.output?.row_count).toBe(5);
  });

  it("answers Your Name searches with that work only", async () => {
    server.use(...createMockHandlers());
    const text = await (await post(query("Find Your Name. locations"))).text(), envelope = settled(text);
    expect(resultsOf(envelope)).toMatchObject({ bangumi_id: "1001", row_count: 3 });
    expect(resultsOf(envelope)?.rows?.map((row) => row.id)).toEqual(["hida-station", "hida-suga", "tokyo-suga"]);
    expect(envelope.message).toContain("君の名は。");
    expect(envelope.generated_title).toContain("君の名は。");
    expect(toolOutput(text, "search_bangumi")?.output?.row_count).toBe(3);
  });

  it("handles malformed or partial chat bodies", async () => {
    server.use(...createMockHandlers());
    expect(resultsOf(settled(await (await post("null")).text()))?.rows).toHaveLength(5);
    expect(resultsOf(settled(await (await post("{")).text()))?.rows).toHaveLength(5);
    expect(settled(await (await post({ messages: "oops" })).text()).intent).toBe("search_bangumi");
    expect(settled(await (await post({ messages: [{ parts: "oops" }] })).text()).intent).toBe("search_bangumi");
    const mixed = await post({ messages: [{ parts: [null, 5, { type: "text" }, { type: "text", text: "ユーフォ" }] }] });
    expect(resultsOf(settled(await mixed.text()))?.bangumi_id).toBe("12345");
  });
});

describe("mock chat route and selection streaming", () => {
  it("streams a route turn with walking-only minutes", async () => {
    server.use(...createMockHandlers());
    const itinerary = itineraryOf(settled(await (await post(query("巡礼ルートを作って"))).text()));
    expect(itinerary).toMatchObject({ anime_title: "響け！ユーフォニアム", point_count: 4, total_walk_minutes: 45 });
    expect(itinerary?.timed_itinerary).toMatchObject({ total_minutes: 125 });
    expect(itinerary?.timed_itinerary?.stops).toHaveLength(4);
  });

  it("answers Your Name routes and picks with that work only", async () => {
    server.use(...createMockHandlers());
    const route = settled(await (await post(query("君の名は。のルートを組んで"))).text());
    expect(itineraryOf(route)?.ordered_points?.map((point) => point.id)).toEqual(["hida-station", "hida-suga"]);
    expect(itineraryOf(route)?.anime_title).toBe("君の名は。");
    expect(route.message).toContain("君の名は。");
    expect(route.generated_title).toContain("君の名は。");
    const selectedText = await (await post({
      messages: [{ parts: [{ type: "text", text: "君の名は。" }] }],
      selected_point_ids: ["hida-station", "hida-suga", 7],
    })).text();
    const selected = settled(selectedText);
    expect(selected.intent).toBe("plan_selected");
    expect(itineraryOf(selected)?.ordered_points?.map((point) => point.id)).toEqual(["hida-station", "hida-suga"]);
    expect(selected.message).toContain("君の名は。");
    expect(toolOutput(selectedText, "plan_selected")?.output?.point_count).toBe(2);
  });
});

describe("mock chat restored-session context", () => {
  it("inherits the prior resolved work on an unnamed route follow-up", async () => {
    server.use(...createMockHandlers());
    const sessionId = "22222222-2222-4222-8222-bbbbbbbbbbbb";
    await (await post(query("Find Your Name. locations"), { "x-session-id": sessionId, "x-turn-id": "turn-context-1" })).text();
    const text = await (await post(twoTurn("Find Your Name. locations", "Plan a route from those spots"), {
      "x-session-id": sessionId, "x-turn-id": "turn-context-2",
    })).text();
    const route = settled(text);
    expect(route.intent).toBe("plan_route");
    expect(itineraryOf(route)).toMatchObject({ anime_title: "君の名は。", point_count: 2 });
    expect(itineraryOf(route)?.ordered_points?.map((point) => point.id)).toEqual(["hida-station", "hida-suga"]);
    expect(route.generated_title).toContain("君の名は。");
  });

  it("keeps an explicit work in the latest message ahead of inherited history", async () => {
    server.use(...createMockHandlers());
    const text = await (await post(twoTurn("Find Your Name. locations", "宇治の巡礼ルートを作って"))).text();
    expect(itineraryOf(settled(text))?.ordered_points?.map((point) => point.id)).toContain("uji-keihan");
  });

  it("inherits stored session work when reopening a seeded session", async () => {
    server.use(...createMockHandlers());
    const text = await (await post(query("Plan a route from those spots"), {
      "x-session-id": "s-suzume", "x-turn-id": "turn-reopen-suzume",
    })).text();
    const route = settled(text);
    expect(route.intent).toBe("plan_route");
    expect(resultsOf(route)?.bangumi_id).toBe("1002");
    expect(itineraryOf(route)).toMatchObject({ anime_title: "すずめの戸締まり", point_count: 2 });
    expect(itineraryOf(route)?.ordered_points?.map((point) => point.id)).toEqual(["kagoshima-bridge", "munakata-shrine"]);
    expect(route.message).toContain("すずめの戸締まり");
    expect(route.generated_title).toContain("すずめの戸締まり");
  });
});
