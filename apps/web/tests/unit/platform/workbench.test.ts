import { describe, expect, it } from "vitest";
import { createMemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { createEdgeHttpWorkbenchGateway } from "../../../src/platform/workbench/edge-http";
import { createRealWorkerEdge } from "./_real-worker-edge";
import { POINT_A, POINT_B, TEST_DRAFT, TEST_STREAM_PARTS } from "./fixtures";
import { defineWorkbenchContract } from "./workbench-contract";

const NOW = 1_800_000_000_000;

function memoryWorkbench() {
  return createMemoryWorkbenchGateway({
    draft: TEST_DRAFT,
    streamParts: TEST_STREAM_PARTS,
    authStatus: { status: "signed_in", accountId: "u1" },
    now: () => NOW,
  });
}

defineWorkbenchContract("memory workbench", () => memoryWorkbench());
defineWorkbenchContract("edge-http workbench over the real workers/api v2 handler", () => {
  const edge = createRealWorkerEdge({ draft: TEST_DRAFT });
  return createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl: edge.fetchImpl });
});

describe("memory workbench edge cases", () => {
  it("serves configured recognition, swaps a second stop, and keeps closed streams empty", async () => {
    const stop = {
      group: { groupId: "a", anchorPointId: "a", points: [POINT_A, POINT_B], swapCandidates: [POINT_B] },
      duration: { transitMinutes: 0, walkMinutes: 4, dwellMinutes: 8 },
    };
    const twoStops = {
      ...TEST_DRAFT,
      stops: [stop, { ...stop, group: { ...stop.group, groupId: "b", anchorPointId: "b", points: [POINT_B], swapCandidates: [] } }],
    };
    const gateway = createMemoryWorkbenchGateway({
      draft: twoStops,
      recognition: { candidates: [{ point: POINT_A, confidence: 0.9 }], clarification: undefined },
    });
    expect((await gateway.recognizeScreenshots([new Blob(["x"])])).candidates[0]?.point.id).toBe("a");
    const swapped = await gateway.swapStop({ sessionId: "s-1", groupId: "a", replacementPointId: "b" });
    expect(swapped.outcome).toBe("swapped");
    const transport = await gateway.openSessionStream("s-1");
    transport.close();
    const iterator = transport.parts[Symbol.asyncIterator]();
    expect((await iterator.next()).done).toBe(true);
  });

  it("recreates a deleted saved route and ignores a missing delete", async () => {
    const gateway = createMemoryWorkbenchGateway({ draft: TEST_DRAFT });
    await gateway.planGuestItinerary({ pointIds: ["a", "b"] });
    const first = await gateway.saveRoute("draft-1", "Kyoto");
    expect(first.pointCount).toBe(2);
    await gateway.deleteSavedRoute(first.routeId);
    await gateway.deleteSavedRoute("missing");
    const second = await gateway.saveRoute("draft-1", "Kyoto");
    expect(second.routeId).not.toBe(first.routeId);
    await expect(gateway.saveRoute("missing-draft", "Kyoto")).rejects.toThrow("at least one point ID");
  });
});

describe("memory workbench default draft and rejections", () => {
  it("synthesizes a deduped default draft, rejects an unknown swap group, and requires point ids to save", async () => {
    const gateway = createMemoryWorkbenchGateway();
    const draft = await gateway.planGuestItinerary({ pointIds: ["a", "b", "a"] });
    expect(draft.draftId).toBe("draft-1");
    expect(draft.stops.map((stop) => stop.group.groupId)).toEqual(["a", "b"]);
    expect(draft.totalPointCount).toBe(2);
    expect(draft.stops[0]?.group.points[0]?.name).toBe("a");
    const missing = await gateway.swapStop({ sessionId: "s-1", groupId: "missing", replacementPointId: "a" });
    expect(missing).toEqual({ outcome: "rejected", reason: "session_expired" });
    await expect(gateway.saveRoute("missing-draft", "Kyoto", [])).rejects.toThrow("at least one point ID");
  });
});
