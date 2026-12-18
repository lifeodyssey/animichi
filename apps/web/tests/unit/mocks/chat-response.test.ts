import type { Point } from "@animichi/contract";
import { describe, expect, it } from "vitest";
import {
  chatEnvelope,
  chatSse,
  explicitBangumiId,
  resolveTurn,
  routeWire,
  searchResults,
  workMeta,
} from "../../../src/mocks/chat-response";
import { buildMockItinerary } from "../../../src/mocks/data";
import type { ItineraryShape, StreamRequest } from "../../../src/mocks/wire";

function request(overrides: Partial<StreamRequest> = {}): StreamRequest {
  return {
    query: "", history: [], intent: "search_bangumi", pointIds: [],
    sessionId: "s-test", operationId: "op-test", ...overrides,
  };
}

function withoutWorkFields(point: Point): Point {
  const bare = { ...point };
  delete bare.title;
  delete bare.title_cn;
  delete bare.cover_url;
  return bare;
}

describe("mock chat response resolution", () => {
  it("resolves every fixture work pattern and leaves unknown text unresolved", () => {
    expect(explicitBangumiId("響け!ユーフォニアム")).toBe("12345");
    expect(explicitBangumiId("Find Your Name. locations")).toBe("1001");
    expect(explicitBangumiId("すずめの戸締まり")).toBe("1002");
    expect(explicitBangumiId("けいおん！")).toBe("1003");
    expect(explicitBangumiId("something else")).toBeUndefined();
  });

  it("falls back safely when a work or search fixture is unknown", () => {
    expect(workMeta("missing")).toEqual({
      id: "missing", title: "聖地", routePointIds: ["uji-keihan", "uji-bridge", "uji-shrine", "uji-daikichiyama"],
    });
    expect(searchResults("missing")).toMatchObject({
      bangumi_id: "missing", row_count: 0, rows: [], title: "聖地 — 全国の巡礼地",
    });
    expect(workMeta("1001").routePointIds).toEqual(["hida-station", "hida-suga"]);
  });

  it("builds route wire fields for known, bare, and transit-containing itineraries", () => {
    const hida = routeWire(buildMockItinerary(["hida-station"]));
    expect(hida).toMatchObject({
      anime_title: "君の名は。", anime_title_cn: "你的名字。", cover_url: "/images/landing/route-suga.webp",
    });
    const base = buildMockItinerary(["uji-keihan", "uji-bridge", "uji-shrine"]);
    const firstPoint = base.ordered_points[0];
    if (firstPoint === undefined) throw new Error("fixture point missing");
    const bare: ItineraryShape = { ...base, ordered_points: [withoutWorkFields(firstPoint), ...base.ordered_points.slice(1)] };
    expect(routeWire(bare).anime_title).toBeUndefined();
    expect(routeWire(bare).anime_title_cn).toBeUndefined();
    expect(routeWire(bare).cover_url).toBeUndefined();
    const firstLeg = base.timed_itinerary.legs[0];
    const secondLeg = base.timed_itinerary.legs[1];
    if (firstLeg === undefined || secondLeg === undefined) throw new Error("fixture legs missing");
    const transit: ItineraryShape = {
      ...base,
      timed_itinerary: { ...base.timed_itinerary, legs: [{ ...firstLeg, mode: "transit" }, secondLeg] },
    };
    expect(routeWire(transit).total_walk_minutes).toBe(15);
  });

});

describe("mock chat response labels and envelopes", () => {
  it("derives selected-route labels from mixed and empty point sets", () => {
    const mixed = resolveTurn(request({
      intent: "plan_selected", pointIds: ["uji-bridge", "hida-station"], query: "君の名は。",
    }));
    expect(mixed.label).toBe("宇治・飛騨");
    expect(mixed.message).toContain("宇治・飛騨で選んだ2か所");
    expect(mixed.title).toBe("宇治・飛騨の聖地巡礼");
    expect(mixed.results.bangumi_id).toBe("12345");

    const empty = resolveTurn(request({
      intent: "plan_selected", pointIds: ["missing"], query: "君の名は。",
    }));
    expect(empty.label).toBe("君の名は。");
    expect(empty.plannedPointCount).toBe(0);
    expect(empty.message).toContain("君の名は。で選んだ0か所");
  });

  it("inherits prior work from history only when the latest query is unnamed", () => {
    const inherited = resolveTurn(request({
      intent: "plan_route", query: "Plan a route from those spots",
      history: ["hello", "Find Your Name. locations"],
    }));
    expect(inherited.bangumiId).toBe("1001");
    expect(inherited.itinerary?.ordered_points.map((point) => point.id)).toEqual(["hida-station", "hida-suga"]);
    const unknownHistory = resolveTurn(request({
      intent: "plan_route", query: "巡礼ルートを作って", history: ["hello"],
    }));
    expect(unknownHistory.bangumiId).toBe("12345");
  });

  it("assembles envelopes and SSE text for search, route, and selection intents", () => {
    const search = resolveTurn(request({ query: "Find Your Name. locations" }));
    const searchEnvelope = chatEnvelope(request({ query: "Find Your Name. locations" }), search);
    expect(searchEnvelope.data.itinerary).toBeUndefined();
    expect(chatSse(request({ query: "Find Your Name. locations" }), search, searchEnvelope)).toContain("search_bangumi");
    const routeRequest = request({ intent: "plan_route", query: "Plan a route from those spots", history: ["Find Your Name. locations"] });
    const route = resolveTurn(routeRequest);
    expect(chatEnvelope(routeRequest, route).data.itinerary?.anime_title).toBe("君の名は。");
    const pickedRequest = request({ intent: "plan_selected", pointIds: ["hida-station", "hida-suga"], query: "君の名は。" });
    const picked = resolveTurn(pickedRequest);
    expect(chatSse(pickedRequest, picked, chatEnvelope(pickedRequest, picked))).toContain("plan_selected");
  });
});
