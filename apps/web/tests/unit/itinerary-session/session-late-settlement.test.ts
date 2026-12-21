import { describe, expect, it, vi } from "vitest";
import type { ItineraryDraftPart, SessionStreamPartV2 } from "@animichi/contract";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import { DURATION, POINT_A, POINT_B, SEED, makeRuntime } from "./fixtures";

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

const BASE_GROUP = { groupId: "a", anchorPointId: "a", points: [POINT_A, POINT_B], swapCandidates: [POINT_B] };
const SWAPPED_GROUP = { ...BASE_GROUP, anchorPointId: "b", swapCandidates: [POINT_A] };

describe("itinerary-session late swap settlements after dispose", () => {
  it("ignores confirmed and rejected swaps that settle after dispose", async () => {
    const confirmedRuntime = makeRuntime();
    let resolveSwap!: (response: { outcome: "swapped"; group: typeof SWAPPED_GROUP; undoToken: string }) => void;
    vi.spyOn(confirmedRuntime.workbench, "swapStop").mockImplementationOnce(() => new Promise((resolve) => { resolveSwap = resolve; }));
    const confirmed = createItinerarySession({ sessionId: "s-1", ports: confirmedRuntime.ports, seed: SEED });
    confirmed.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user");
    await flushMicrotasks();
    confirmed.dispose();
    resolveSwap({ outcome: "swapped", group: SWAPPED_GROUP, undoToken: "swap" });
    await flushMicrotasks();
    expect(confirmed.snapshot().error).toBeUndefined();

    const rejectedRuntime = makeRuntime();
    let rejectSwap!: (error: Error) => void;
    vi.spyOn(rejectedRuntime.workbench, "swapStop").mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectSwap = reject; }));
    const rejected = createItinerarySession({ sessionId: "s-1", ports: rejectedRuntime.ports, seed: SEED });
    rejected.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user");
    await flushMicrotasks();
    rejected.dispose();
    rejectSwap(new Error("offline"));
    await flushMicrotasks();
    expect(rejected.snapshot().error).toBeUndefined();
  });
});

describe("itinerary-session late stream failures and later-point anchors", () => {
  it("ignores a stream failure after dispose and adopts a draft anchored on a later point", async () => {
    const { ports } = makeRuntime();
    let rejectPart!: (error: Error) => void;
    const transport = {
      parts: {
        [Symbol.asyncIterator]: () => ({
          next: () => new Promise<IteratorResult<SessionStreamPartV2>>((_resolve, reject) => { rejectPart = reject; }),
          return: () => Promise.resolve({ done: true as const, value: undefined }),
        }),
      },
      send: () => Promise.resolve(),
      close: () => undefined,
    };
    const failing = createItinerarySession({ sessionId: "s-1", ports, transport });
    await flushMicrotasks();
    failing.dispose();
    rejectPart(new Error("dropped"));
    await flushMicrotasks();
    expect(failing.snapshot().error).toBeUndefined();

    const anchorB: ItineraryDraftPart = {
      type: "itinerary_draft",
      draftId: "draft-b",
      stops: [{ group: { ...BASE_GROUP, anchorPointId: "b", swapCandidates: [POINT_A] }, duration: DURATION }],
      duration: DURATION,
      totalPointCount: 2,
    };
    const withAnchorB = makeRuntime({ streamParts: [anchorB] });
    const loaded = createItinerarySession({ sessionId: "s-2", ports: withAnchorB.ports });
    await vi.waitFor(() => { expect(loaded.snapshot().clusters[0]?.anchorPoint.id).toBe("b"); });
    loaded.dispose();
  });
});
