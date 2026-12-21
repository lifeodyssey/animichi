import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import { AGENT_GUARD_REASON, isUserGestureOnlyAction, isUserGestureOnlyCommand } from "../../../src/features/itinerary-session/guardrail";
import { SEED, makeRuntime } from "./fixtures";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("itinerary-session agent-origin guardrail", () => {
  it("rejects agent-origin save_route and leaves claim/save untouched", async () => {
    const { ports, workbench } = makeRuntime();
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    const blocked = session.act({ type: "save_route", title: "Kyoto" }, "agent");
    expect(blocked).toMatchObject({ type: "rejected", reason: AGENT_GUARD_REASON });
    await Promise.resolve();
    expect(workbench.claimedDevices).toEqual([]);
    expect(workbench.savedRoutes).toEqual([]);
    session.dispose();
  });

  it("recognizes the user-gesture-only action vocabulary", () => {
    expect(isUserGestureOnlyAction("save")).toBe(true);
    expect(isUserGestureOnlyAction("delete")).toBe(true);
    expect(isUserGestureOnlyAction("retainExif")).toBe(true);
    expect(isUserGestureOnlyAction("swap_anchor")).toBe(false);
    expect(isUserGestureOnlyCommand("save_route")).toBe(true);
  });

  it("accepts user save_route, claims once, and does not duplicate SavedRoutes", async () => {
    const { ports, workbench } = makeRuntime();
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED, deviceId: "dev-1" });
    expect(session.act({ type: "save_route", title: " " }, "user")).toMatchObject({ type: "rejected", reason: "title_required" });
    expect(session.act({ type: "save_route", title: "Kyoto" }, "user").type).toBe("accepted");
    await vi.waitFor(() => { expect(workbench.savedRoutes).toHaveLength(1); });
    expect(session.act({ type: "save_route", title: "Kyoto" }, "user").type).toBe("accepted");
    await Promise.resolve();
    expect(workbench.claimedDevices).toEqual(["dev-1"]);
    expect(workbench.savedRoutes).toHaveLength(1);
    session.dispose();
  });
});

describe("itinerary-session 6-second undo", () => {
  it("swaps an anchor, restores it on undo within 6 seconds, and clears the timer", () => {
    const { ports } = makeRuntime();
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    const start = session.snapshot().undoAvailableUntil;
    expect(start).toBeUndefined();
    const swapped = session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user");
    expect(swapped.type).toBe("accepted");
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("b");
    expect(session.snapshot().undoAvailableUntil).toBeDefined();
    vi.advanceTimersByTime(5_000);
    expect(session.act({ type: "undo" }, "user").type).toBe("accepted");
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("a");
    expect(session.snapshot().undoAvailableUntil).toBeUndefined();
    session.dispose();
  });

  it("expires the undo window after 6 seconds", () => {
    const { ports } = makeRuntime();
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user");
    vi.advanceTimersByTime(6_000);
    expect(session.snapshot().undoAvailableUntil).toBeUndefined();
    expect(session.act({ type: "undo" }, "user")).toMatchObject({ type: "rejected", reason: "nothing_to_undo" });
    session.dispose();
  });

  it("rejects an undo whose wall-clock window already elapsed before the timer fired", () => {
    const { ports } = makeRuntime();
    let clock = 1_800_000_000_000;
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED, now: () => clock });
    session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user");
    clock += 6_001;
    expect(session.act({ type: "undo" }, "user")).toMatchObject({ type: "rejected", reason: "undo_expired" });
    expect(session.snapshot().undoAvailableUntil).toBeUndefined();
    session.dispose();
  });

  it("drains the undo timer on dispose and rejects later commands", () => {
    const { ports } = makeRuntime();
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user");
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    session.dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect(session.act({ type: "dismiss_error" }, "user")).toMatchObject({ type: "rejected", reason: "session_disposed" });
    const unsubscribe = session.subscribe(() => undefined);
    unsubscribe();
  });
});

describe("itinerary-session subscriptions and lifecycle", () => {
  it("notifies subscribers per revision and stops after unsubscribe or dispose", () => {
    const { ports } = makeRuntime();
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    const seen: number[] = [];
    const unsubscribe = session.subscribe((view) => { seen.push(view.revision); });
    session.act({ type: "dismiss_error" }, "user");
    expect(seen).toEqual([1]);
    unsubscribe();
    session.act({ type: "dismiss_error" }, "user");
    expect(seen).toEqual([1]);
    session.dispose();
    session.dispose();
  });

  it("closes an injected transport when disposed before attachment", () => {
    const { ports } = makeRuntime();
    const close = vi.fn();
    const transport = {
      parts: { [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve({ done: true as const, value: undefined }) }) },
      send: () => Promise.resolve(),
      close,
    };
    const session = createItinerarySession({ sessionId: "s-1", ports, transport });
    session.dispose();
    return vi.waitFor(() => { expect(close).toHaveBeenCalledTimes(1); });
  });

  it("reports upstream_unavailable when the stream iterable throws", async () => {
    const { ports, workbench } = makeRuntime();
    vi.spyOn(workbench, "openSessionStream").mockResolvedValue({
      parts: { [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new Error("dropped")) }) },
      send: () => Promise.resolve(),
      close: () => undefined,
    });
    const session = createItinerarySession({ sessionId: "s-1", ports });
    await vi.waitFor(() => { expect(session.snapshot().error).toBe("upstream_unavailable"); });
    session.dispose();
  });

  it("reports zero total points before any draft arrives", () => {
    const { ports, workbench } = makeRuntime();
    vi.spyOn(workbench, "openSessionStream").mockReturnValue(new Promise(() => undefined));
    const session = createItinerarySession({ sessionId: "s-1", ports });
    expect(session.query({ type: "total_point_count" })).toEqual({ type: "count", count: 0 });
    session.dispose();
  });
});

describe("itinerary-session command rejections and query surface", () => {
  it("rejects unknown groups, non-candidates, unknown choices, and empty undo", () => {
    const { ports } = makeRuntime();
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    expect(session.act({ type: "swap_anchor", groupId: "missing", replacementPointId: "b" }, "user")).toMatchObject({ type: "rejected", reason: "unknown_group" });
    expect(session.act({ type: "swap_anchor", groupId: "a", replacementPointId: "missing" }, "user")).toMatchObject({ type: "rejected", reason: "not_a_candidate" });
    expect(session.act({ type: "answer_clarification", choiceId: "missing" }, "user")).toMatchObject({ type: "rejected", reason: "unknown_choice" });
    expect(session.act({ type: "undo" }, "user")).toMatchObject({ type: "rejected", reason: "nothing_to_undo" });
    expect(session.act({ type: "dismiss_error" }, "user").type).toBe("accepted");
    session.dispose();
  });

  it("answers queries for a point, candidates, and total count", () => {
    const { ports } = makeRuntime();
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    expect(session.query({ type: "cluster_of_point", pointId: "a" })).toMatchObject({ type: "cluster", cluster: { groupId: "a" } });
    expect(session.query({ type: "cluster_of_point", pointId: "b" })).toMatchObject({ type: "cluster", cluster: { groupId: "a" } });
    expect(session.query({ type: "cluster_of_point", pointId: "z" })).toEqual({ type: "not_found" });
    expect(session.query({ type: "swap_candidates", groupId: "a" })).toEqual({ type: "candidates", candidates: [expect.objectContaining({ id: "b" })] });
    expect(session.query({ type: "swap_candidates", groupId: "z" })).toEqual({ type: "not_found" });
    expect(session.query({ type: "total_point_count" })).toEqual({ type: "count", count: 2 });
    session.dispose();
  });
});
