/**
 * SUT: the place-selection answer lane — the native `search_nearby`
 * selection response carries its found spots in `data.results.rows` with
 * NO itinerary, and the workbench must render them as selectable Points.
 */

import { describe, expect, it } from "vitest";
import {
  SESSION, flushMicrotasks, nextPart, pathOf, quietBaseline, sseStream, agentGateway,
} from "./agent-lane-fixture";

/* The REAL native selection response shape: intent search_nearby, rows in
 * data.results.rows, and deliberately NO data.itinerary — scripted
 * itinerary responses are exactly the shape this finding disproved. */
function selectionChunks(): readonly unknown[] {
  const rows = [
    { id: "byodo-in", name: "平等院", lat: 34.8, lng: 135.8, bangumi_id: "b-1" },
    { id: "uji-bridge", name: "宇治橋", lat: 34.9, lng: 135.8, bangumi_id: "b-1" },
    { id: "broken-row", lat: 34.8 },
  ];
  return [
    { type: "data-response", id: "response", data: { intent: "search_nearby", status: "ok", success: true, message: "Nearby search complete", data: { results: { kind: "nearby", rows, row_count: rows.length } } } },
  ];
}

function selectionGateway() {
  return agentGateway((input, init) => {
    const path = pathOf(input);
    if (path === "/v1/chat") return Promise.resolve(sseStream(selectionChunks()));
    return quietBaseline({})(input, init);
  });
}

describe("the results row stays bounded", () => {
  it("more than six rows truncate to exactly MAX_RESULT_POINTS", async () => {
    const rows = Array.from({ length: 9 }, (_, index) => ({ id: `p-${String(index)}`, name: `Spot ${String(index)}` }));
    const chunks = [{ type: "data-response", id: "response", data: { intent: "search_nearby", status: "ok", success: true, message: "found", data: { results: { kind: "nearby", rows, row_count: rows.length } } } }];
    const gateway = agentGateway((input, init) => {
      if (pathOf(input) === "/v1/chat") return Promise.resolve(sseStream(chunks));
      return quietBaseline({})(input, init);
    });
    const transport = await gateway.openSessionStream(SESSION);
    await transport.send("選んだ");
    await flushMicrotasks();
    const parts = [await nextPart(transport.parts), await nextPart(transport.parts)];
    transport.close();
    const block = parts.find((part) => part?.type === "micro_block");
    const points = block?.type === "micro_block" && block.block.kind === "SearchResultPoints" ? block.block.points : [];
    expect(points).toHaveLength(6);
    expect(points[0]?.id).toBe("p-0");
  });
});

describe("the selection results render as selectable points", () => {
  it("a search_nearby answer with rows and no itinerary emits the selectable-points micro block", async () => {
    const gateway = selectionGateway();
    const transport = await gateway.openSessionStream(SESSION);
    await transport.send("宇治で選んだ");
    await flushMicrotasks();
    const first = await nextPart(transport.parts);
    const second = await nextPart(transport.parts);
    transport.close();
    expect(first).toMatchObject({ type: "assistant_message", text: "Nearby search complete" });
    expect(second).toMatchObject({
      type: "micro_block",
      block: { kind: "SearchResultPoints", points: [{ id: "byodo-in", name: "平等院" }, { id: "uji-bridge", name: "宇治橋" }] },
    });
  });

  it("a malformed row drops out alone without sinking the valid spots", async () => {
    const gateway = selectionGateway();
    const transport = await gateway.openSessionStream(SESSION);
    await transport.send("宇治で選んだ");
    await flushMicrotasks();
    const parts = [await nextPart(transport.parts), await nextPart(transport.parts)];
    transport.close();
    const block = parts.find((part) => part?.type === "micro_block");
    const points = block?.type === "micro_block" && block.block.kind === "SearchResultPoints" ? block.block.points : [];
    expect(points).toHaveLength(2);
    expect(points.some((point) => point.name === "undefined")).toBe(false);
  });
});
