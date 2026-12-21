import { describe, expect, it, vi } from "vitest";
import type { SwapStopResponse } from "@animichi/contract";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import { DRAFT, POINT_A, POINT_B, SEED, makeRuntime } from "./fixtures";

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolveFn = (_value: T): void => undefined;
  const promise = new Promise<T>((resolve) => { resolveFn = resolve; });
  return { promise, resolve: resolveFn };
}

const BASE_GROUP = {
  groupId: "a",
  anchorPointId: "a",
  points: [POINT_A, POINT_B],
  swapCandidates: [POINT_B],
};
const SWAPPED_GROUP = {
  ...BASE_GROUP,
  anchorPointId: "b",
  swapCandidates: [POINT_A],
};

describe("itinerary-session swap persistence through the workbench", () => {
  it("swaps optimistically, confirms through swapStop, and reverses the swap on undo", async () => {
    const { ports, workbench } = makeRuntime({ draft: DRAFT });
    const swapSpy = vi.spyOn(workbench, "swapStop")
      .mockResolvedValueOnce({ outcome: "swapped", group: SWAPPED_GROUP, undoToken: "undo-b" })
      .mockResolvedValueOnce({ outcome: "swapped", group: BASE_GROUP, undoToken: "undo-a" });
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    expect(session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user").type).toBe("accepted");
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("b");
    await flushMicrotasks();
    expect(swapSpy).toHaveBeenCalledWith({ sessionId: "s-1", groupId: "a", replacementPointId: "b" });
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("b");
    expect(session.snapshot().error).toBeUndefined();
    expect(session.snapshot().undoAvailableUntil).toBeDefined();

    expect(session.act({ type: "undo" }, "user").type).toBe("accepted");
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("a");
    await flushMicrotasks();
    expect(swapSpy).toHaveBeenLastCalledWith({ sessionId: "s-1", groupId: "a", replacementPointId: "a" });
    expect(session.snapshot().error).toBeUndefined();
    session.dispose();
  });

  it("rolls back the optimistic swap and surfaces a notice when the server rejects it", async () => {
    const { ports, workbench } = makeRuntime({ draft: DRAFT });
    const swapSpy = vi.spyOn(workbench, "swapStop").mockResolvedValueOnce({
      outcome: "rejected", reason: "not_a_candidate",
    });
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    expect(session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user").type).toBe("accepted");
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("b");
    await flushMicrotasks();
    expect(swapSpy).toHaveBeenCalledWith({ sessionId: "s-1", groupId: "a", replacementPointId: "b" });
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("a");
    expect(session.snapshot().error).toBe("invalid_input");
    expect(session.snapshot().undoAvailableUntil).toBeUndefined();
    session.dispose();
  });

  it("rolls back with upstream_unavailable when the swap request throws", async () => {
    const { ports, workbench } = makeRuntime({ draft: DRAFT });
    vi.spyOn(workbench, "swapStop").mockRejectedValueOnce(new Error("offline"));
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user");
    await flushMicrotasks();
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("a");
    expect(session.snapshot().error).toBe("upstream_unavailable");
    session.dispose();
  });
});

describe("itinerary-session save waits for pending swaps", () => {
  it("waits for a rejected swap to roll back before saving the settled anchor", async () => {
    const { ports, workbench } = makeRuntime({ draft: DRAFT });
    const swap = deferred<SwapStopResponse>();
    const swapSpy = vi.spyOn(workbench, "swapStop").mockReturnValueOnce(swap.promise);
    const saveSpy = vi.spyOn(workbench, "saveRoute");
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    expect(session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user").type).toBe("accepted");
    expect(session.act({ type: "save_route", title: "Kyoto" }, "user").type).toBe("accepted");
    await flushMicrotasks();
    expect(saveSpy).not.toHaveBeenCalled();
    swap.resolve({ outcome: "rejected", reason: "not_a_candidate" });
    await vi.waitFor(() => { expect(saveSpy).toHaveBeenCalledTimes(1); });
    expect(swapSpy).toHaveBeenCalledWith({ sessionId: "s-1", groupId: "a", replacementPointId: "b" });
    expect(saveSpy).toHaveBeenCalledWith("draft-1", "Kyoto", ["a", "b"], expect.anything());
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("a");
    expect(session.snapshot().error).toBe("invalid_input");
    session.dispose();
  });

  it("waits for an accepted swap and saves the server-confirmed anchor", async () => {
    const { ports, workbench } = makeRuntime({ draft: DRAFT });
    const swap = deferred<SwapStopResponse>();
    vi.spyOn(workbench, "swapStop").mockReturnValueOnce(swap.promise);
    const saveSpy = vi.spyOn(workbench, "saveRoute");
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    expect(session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user").type).toBe("accepted");
    expect(session.act({ type: "save_route", title: "Kyoto" }, "user").type).toBe("accepted");
    await flushMicrotasks();
    expect(saveSpy).not.toHaveBeenCalled();
    swap.resolve({ outcome: "swapped", group: SWAPPED_GROUP, undoToken: "undo-b" });
    await vi.waitFor(() => { expect(saveSpy).toHaveBeenCalledTimes(1); });
    expect(saveSpy).toHaveBeenCalledWith("draft-1", "Kyoto", ["b", "a"], expect.anything());
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("b");
    expect(session.snapshot().error).toBeUndefined();
    session.dispose();
  });
});
