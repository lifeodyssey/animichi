import { describe, expect, it, vi } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import type { GuestStorePort, V4RuntimePorts } from "../../../src/platform/ports";
import { DURATION, POINT_A, POINT_B, SEED, makeRuntime } from "./fixtures";

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

const BASE_GROUP = { groupId: "a", anchorPointId: "a", points: [POINT_A, POINT_B], swapCandidates: [POINT_B] };
const SWAPPED_GROUP = { ...BASE_GROUP, anchorPointId: "b", swapCandidates: [POINT_A] };

const POINT_C = { ...POINT_A, id: "c", latitude: 36, longitude: 136 };
const POINT_D = { ...POINT_B, id: "d", latitude: 36.00005, longitude: 136 };
const GROUP_B = { groupId: "b", anchorPointId: "c", points: [POINT_C, POINT_D], swapCandidates: [POINT_D] };
const GROUP_B_SWAPPED = { ...GROUP_B, anchorPointId: "d", swapCandidates: [POINT_C] };
const TWO_CLUSTER_SEED = {
  sessionId: "s-1",
  draftId: "draft-1",
  clusters: [
    { groupId: "a", anchorPoint: POINT_A, memberPoints: [POINT_B], swapCandidates: [POINT_B], duration: DURATION },
    { groupId: "b", anchorPoint: POINT_C, memberPoints: [POINT_D], swapCandidates: [POINT_D], duration: DURATION },
  ],
  totalPointCount: 4,
};

function syncThrowingStore(): GuestStorePort {
  return {
    readDraft: () => Promise.resolve(undefined),
    writeDraft: () => { throw new Error("sync write failure"); },
    clearDraft: () => Promise.resolve(),
    appendCheckIn: () => Promise.resolve(),
    readCheckInOutbox: () => Promise.resolve([]),
    dropCheckIns: () => Promise.resolve(),
  };
}

describe("itinerary-session swap edge outcomes", () => {
  it("maps an expired server rejection to a session_expired notice", async () => {
    const { ports, workbench } = makeRuntime({ draft: { type: "itinerary_draft", draftId: "draft-1", stops: [{ group: BASE_GROUP, duration: DURATION }], duration: DURATION, totalPointCount: 2 } });
    vi.spyOn(workbench, "swapStop").mockResolvedValueOnce({ outcome: "rejected", reason: "session_expired" });
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user");
    await flushMicrotasks();
    expect(session.snapshot().error).toBe("session_expired");
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("a");
    session.dispose();
  });

  it("reconciles a server-confirmed group that differs from the optimistic cluster", async () => {
    const { ports, workbench } = makeRuntime({ draft: { type: "itinerary_draft", draftId: "draft-1", stops: [{ group: BASE_GROUP, duration: DURATION }], duration: DURATION, totalPointCount: 2 } });
    vi.spyOn(workbench, "swapStop").mockResolvedValueOnce({
      outcome: "swapped", group: { ...SWAPPED_GROUP, swapCandidates: [] }, undoToken: "u",
    });
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user");
    await flushMicrotasks();
    expect(session.query({ type: "swap_candidates", groupId: "a" })).toEqual({ type: "candidates", candidates: [] });
    session.dispose();
  });

});

describe("itinerary-session superseded swap generations", () => {
  it("rolls back an optimistic swap after a stale server rejection when undo superseded it", async () => {
    const { ports, workbench } = makeRuntime();
    const swapSpy = vi.spyOn(workbench, "swapStop").mockResolvedValueOnce({ outcome: "rejected", reason: "not_a_candidate" });
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user");
    session.act({ type: "undo" }, "user");
    await flushMicrotasks();
    expect(swapSpy).toHaveBeenCalledTimes(1);
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("a");
    expect(session.snapshot().error).toBeUndefined();
    session.dispose();
  });

  it("ignores a confirmed response whose swap generation was superseded by undo", async () => {
    const { ports, workbench } = makeRuntime();
    let resolveFirst!: (response: { outcome: "swapped"; group: typeof SWAPPED_GROUP; undoToken: string }) => void;
    const swapSpy = vi.spyOn(workbench, "swapStop")
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValueOnce({ outcome: "swapped", group: BASE_GROUP, undoToken: "undo" });
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user");
    await flushMicrotasks();
    session.act({ type: "undo" }, "user");
    resolveFirst({ outcome: "swapped", group: SWAPPED_GROUP, undoToken: "swap" });
    await flushMicrotasks();
    expect(swapSpy).toHaveBeenCalledTimes(2);
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("a");
    expect(session.snapshot().error).toBeUndefined();
    session.dispose();
  });

});

describe("itinerary-session undo reverse swap failures", () => {
  it("reverts an undo when the reverse swap is rejected or throws", async () => {
    const rejected = makeRuntime({ draft: { type: "itinerary_draft", draftId: "draft-1", stops: [{ group: BASE_GROUP, duration: DURATION }], duration: DURATION, totalPointCount: 2 } });
    vi.spyOn(rejected.workbench, "swapStop")
      .mockResolvedValueOnce({ outcome: "swapped", group: SWAPPED_GROUP, undoToken: "swap" })
      .mockResolvedValueOnce({ outcome: "rejected", reason: "not_a_candidate" });
    const first = createItinerarySession({ sessionId: "s-1", ports: rejected.ports, seed: SEED });
    first.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user");
    await flushMicrotasks();
    first.act({ type: "undo" }, "user");
    await flushMicrotasks();
    expect(first.snapshot().clusters[0]?.anchorPoint.id).toBe("b");
    expect(first.snapshot().error).toBe("invalid_input");
    first.dispose();

    const thrown = makeRuntime({ draft: { type: "itinerary_draft", draftId: "draft-1", stops: [{ group: BASE_GROUP, duration: DURATION }], duration: DURATION, totalPointCount: 2 } });
    vi.spyOn(thrown.workbench, "swapStop")
      .mockResolvedValueOnce({ outcome: "swapped", group: SWAPPED_GROUP, undoToken: "swap" })
      .mockRejectedValueOnce(new Error("offline"));
    const second = createItinerarySession({ sessionId: "s-1", ports: thrown.ports, seed: SEED });
    second.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user");
    await flushMicrotasks();
    second.act({ type: "undo" }, "user");
    await flushMicrotasks();
    expect(second.snapshot().clusters[0]?.anchorPoint.id).toBe("b");
    expect(second.snapshot().error).toBe("upstream_unavailable");
    second.dispose();
  });
});

describe("itinerary-session stream, write, and command edge cases", () => {
  it("restores a rejected swap without clearing a newer group's undo", async () => {
    const { ports, workbench } = makeRuntime();
    let rejectFirst!: (error: Error) => void;
    vi.spyOn(workbench, "swapStop").mockImplementation((request) => {
      if (request.groupId === "a") return new Promise((_resolve, reject) => { rejectFirst = reject; });
      return Promise.resolve({ outcome: "swapped", group: GROUP_B_SWAPPED, undoToken: "b" });
    });
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: TWO_CLUSTER_SEED });
    session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user");
    session.act({ type: "swap_anchor", groupId: "b", replacementPointId: "d" }, "user");
    await flushMicrotasks();
    rejectFirst(new Error("down"));
    await flushMicrotasks();
    expect(session.query({ type: "swap_candidates", groupId: "b" })).toEqual({ type: "candidates", candidates: [POINT_C] });
    expect(session.snapshot().undoAvailableUntil).toBeDefined();
    expect(session.snapshot().error).toBe("upstream_unavailable");
    session.dispose();
  });

  it("survives a synchronous guest-store write throw and rejects saving without points", async () => {
    const { ports } = makeRuntime();
    const wrapped: V4RuntimePorts = { ...ports, guestStore: syncThrowingStore() };
    const session = createItinerarySession({ sessionId: "s-1", ports: wrapped, seed: SEED });
    expect(session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user").type).toBe("accepted");
    await flushMicrotasks();
    const empty = createItinerarySession({ sessionId: "s-2", ports: wrapped });
    expect(empty.act({ type: "save_route", title: "Kyoto" }, "user")).toMatchObject({ type: "rejected", reason: "no_points" });
    session.dispose();
    empty.dispose();
  });

  it("ignores invalid stream parts and stream rejections after dispose", async () => {
    const { ports, workbench } = makeRuntime({ streamParts: [{ type: "bogus" } as unknown as SessionStreamPartV2, { type: "fox_stage", stage: "planning" }] });
    const session = createItinerarySession({ sessionId: "s-1", ports });
    /* A fox_stage outside an active turn is replay noise (the fresh GET
     * stream replays it before the visitor acts): the idle posture holds. */
    await flushMicrotasks();
    expect(session.snapshot().stage).toBe("idle");
    expect(session.snapshot().turnActive).not.toBe(true);
    session.dispose();

    let rejectOpen!: (error: Error) => void;
    vi.spyOn(workbench, "openSessionStream").mockReturnValue(new Promise((_resolve, reject) => { rejectOpen = reject; }));
    const disposed = createItinerarySession({ sessionId: "s-2", ports });
    disposed.dispose();
    rejectOpen(new Error("offline"));
    await flushMicrotasks();
    expect(disposed.snapshot().error).toBeUndefined();
  });

});

describe("itinerary-session dispose during reverse swap", () => {
  it("keeps the local undo when the reverse swap settles after dispose", async () => {
    const { ports, workbench } = makeRuntime({ draft: { type: "itinerary_draft", draftId: "draft-1", stops: [{ group: BASE_GROUP, duration: DURATION }], duration: DURATION, totalPointCount: 2 } });
    let rejectReverse!: (error: Error) => void;
    vi.spyOn(workbench, "swapStop")
      .mockResolvedValueOnce({ outcome: "swapped", group: SWAPPED_GROUP, undoToken: "swap" })
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectReverse = reject; }));
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user");
    await flushMicrotasks();
    session.act({ type: "undo" }, "user");
    await flushMicrotasks();
    session.dispose();
    rejectReverse(new Error("offline"));
    await flushMicrotasks();
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("a");
    expect(session.snapshot().error).toBeUndefined();
  });
});
