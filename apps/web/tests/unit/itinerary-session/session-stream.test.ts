import { describe, expect, it, vi } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import { DRAFT, POINT_B, SEED, makeRuntime } from "./fixtures";

const STREAM_PARTS: readonly SessionStreamPartV2[] = [
  { type: "fox_stage", stage: "planning" },
  { type: "screenshot_recognition", metadata: { screenshotCount: 1, recognizedCount: 0 }, candidates: [], clarification: "Which scene?" },
  DRAFT,
  { type: "micro_block", block: { kind: "ClarifyChoiceChips", question: "Which day?", choices: [{ id: "sat", label: "Saturday" }, { id: "sun", label: "Sunday" }] } },
  { type: "micro_block", block: { kind: "TransitWalkStrip", transitMinutes: 4, walkMinutes: 7 } },
  { type: "session_error", code: "internal", message: "boom", retryable: false },
];

describe("itinerary-session stream consumption", () => {
  it("validates stream parts into settled clusters, micro-blocks, and a terminal error", async () => {
    const { ports } = makeRuntime({ streamParts: STREAM_PARTS });
    const session = createItinerarySession({ sessionId: "s-1", ports });
    await vi.waitFor(() => { expect(session.snapshot().error).toBe("internal"); });
    expect(session.snapshot().stage).toBe("settled");
    expect(session.snapshot().seed?.draftId).toBe("draft-1");
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("a");
    expect(session.snapshot().clusters[0]?.memberPoints.map((point) => point.id)).toEqual(["b"]);
    expect(session.snapshot().clusters[0]?.duration).toEqual(DRAFT.duration);
    expect(session.snapshot().microBlocks).toHaveLength(2);
    expect(session.query({ type: "total_point_count" })).toEqual({ type: "count", count: 2 });
    expect(session.act({ type: "answer_clarification", choiceId: "sat" }, "user").type).toBe("accepted");
    expect(session.act({ type: "dismiss_error" }, "user").type).toBe("accepted");
    expect(session.snapshot().error).toBeUndefined();
    session.dispose();
  });

  it("persists the initial seed draft to the guest store", async () => {
    const { ports, guestStore } = makeRuntime();
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    await vi.waitFor(async () => { expect((await guestStore.readDraft())?.draftId).toBe("draft-1"); });
    const draft = await guestStore.readDraft();
    expect(draft?.pointIds).toEqual(["a", "b"]);
    expect(draft?.clustersJson).toContain("\"groupId\":\"a\"");
    expect(session.snapshot().clusters[0]?.memberPoints.map((point) => point.id)).toEqual(["b"]);
    session.dispose();
  });

  it("reports upstream_unavailable when the port cannot open a stream", async () => {
    const { ports, workbench } = makeRuntime();
    vi.spyOn(workbench, "openSessionStream").mockRejectedValueOnce(new Error("offline"));
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    await vi.waitFor(() => { expect(session.snapshot().error).toBe("upstream_unavailable"); });
    session.dispose();
  });

  it("persists swapped clusters and ignores unsupported stream parts", async () => {
    const { ports, guestStore } = makeRuntime({ draft: DRAFT, streamParts: [DRAFT] });
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user");
    await vi.waitFor(async () => { expect((await guestStore.readDraft())?.clustersJson).toContain(POINT_B.id); });
    session.dispose();
  });
});

describe("seeded fox stages and transport faults", () => {
  it("a fox_stage applies to a seeded session — refinement continues server-side", async () => {
    const { ports } = makeRuntime({ streamParts: [{ type: "fox_stage", stage: "planning" }] });
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    await vi.waitFor(() => { expect(session.snapshot().stage).toBe("planning"); });
    session.dispose();
  });

  it("a rejected transport send is answered as upstream_unavailable, without throwing", async () => {
    const { ports } = makeRuntime({ streamParts: [] });
    const transport = {
      parts: { [Symbol.asyncIterator]() { return { next: () => Promise.resolve({ done: true, value: undefined }) }; } },
      send: () => Promise.reject(new Error("offline")),
      close: () => undefined,
    };
    const session = createItinerarySession({ sessionId: "s-1", ports, transport });
    const result = await session.sendMessage("uji", "user");
    expect(result.type).toBe("rejected");
    expect(session.snapshot().error).toBe("upstream_unavailable");
    session.dispose();
  });

});
