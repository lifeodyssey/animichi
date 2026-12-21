import { describe, expect, it, vi } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import { DRAFT, POINT_B, SEED, makeRuntime, streamingGatewayOf } from "./fixtures";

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
      parts: { [Symbol.asyncIterator]() { return { next: (): Promise<IteratorResult<SessionStreamPartV2>> => Promise.resolve({ done: true, value: undefined }) }; } },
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

/* The error→retry transport contract, proven end-to-end by the live-edge
 * browser leg: a retryable stream error is a failed TURN, not a dead
 * transport. The guidance copy tells the visitor to try again, and that
 * retry must ride the same stream the error arrived on. Closing the
 * transport on every error — the defect the browser proof caught — aborts
 * the signal every later send shares, silently turning one recoverable
 * failure into a dead composer. Only session_expired is terminal. */
describe("itinerary-session error and transport lifetime", () => {
  it("keeps the transport open after a retryable error so the next message is the retry", async () => {
    const failure: SessionStreamPartV2 = { type: "session_error", code: "planning_failed", message: "boom", retryable: true };
    const base = makeRuntime({ streamParts: [] });
    const streamed = streamingGatewayOf(base.workbench, [failure]);
    const session = createItinerarySession({ sessionId: "s-1", ports: { ...base.ports, workbench: streamed } });
    /* The edge answers the first send with the failure part on the same
     * transport; the retry sends over that very transport afterwards. */
    await session.sendMessage("first", { details: { source: "user" } });
    await vi.waitFor(() => { expect(session.snapshot().error).toBe("planning_failed"); });
    const before = streamed.sentMessages.length;
    expect((await session.sendMessage("again", { details: { source: "user" } })).type).toBe("accepted");
    expect(streamed.sentMessages.length).toBe(before + 1);
    session.dispose();
  });

  it("closes the transport when the stream reports session_expired", async () => {
    const expired: SessionStreamPartV2 = { type: "session_error", code: "session_expired", message: "gone", retryable: false };
    const base = makeRuntime({ streamParts: [] });
    const streamed = streamingGatewayOf(base.workbench, [expired]);
    const close = vi.fn();
    const originalOpen = streamed.openSessionStream.bind(streamed);
    const spied = Object.create(streamed, {
      openSessionStream: { value: async () => {
        const transport = await originalOpen("s-1");
        return { ...transport, close: () => { close(); transport.close(); } };
      } },
    }) as typeof streamed;
    const session = createItinerarySession({ sessionId: "s-1", ports: { ...base.ports, workbench: spied } });
    await session.sendMessage("first", { details: { source: "user" } });
    await vi.waitFor(() => { expect(session.snapshot().error).toBe("session_expired"); });
    expect(close).toHaveBeenCalledTimes(1);
    session.dispose();
  });
});
