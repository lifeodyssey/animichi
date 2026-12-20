import { describe, expect, it } from "vitest";
import { createMemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { createEdgeHttpWorkbenchGateway } from "../../../src/platform/workbench/edge-http";
import { createRealWorkerEdge } from "./_real-worker-edge";
import { TEST_DRAFT, TEST_STREAM_PARTS } from "./fixtures";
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
