/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TURN_TIMEOUT_MS, useTurnTimeout } from "../../../src/features/chat/use-turn-timeout";

afterEach(() => { vi.useRealTimers(); });

describe("useTurnTimeout with ref-backed transport activity", () => {
  it("survives a long silent turn while transport heartbeat bytes arrive without re-arming per chunk", () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const stop = vi.fn();
    let lastActivity = Date.now();
    const view = renderHook(() => useTurnTimeout("streaming", stop, () => lastActivity));
    const initialCalls = setTimeoutSpy.mock.calls.length;
    act(() => { vi.advanceTimersByTime(50_000); });
    lastActivity = Date.now();
    act(() => { vi.advanceTimersByTime(50_000); });
    lastActivity = Date.now();
    expect(setTimeoutSpy.mock.calls.length).toBe(initialCalls);
    act(() => { vi.advanceTimersByTime(100_000); });
    expect(stop).not.toHaveBeenCalled();
    expect(view.result.current.timedOut).toBe(false);
    act(() => { vi.advanceTimersByTime(TURN_TIMEOUT_MS - 100_000); });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(view.result.current.timedOut).toBe(true);
    act(() => { view.result.current.reset(); });
    expect(view.result.current.timedOut).toBe(false);
    setTimeoutSpy.mockRestore();
  });
});
