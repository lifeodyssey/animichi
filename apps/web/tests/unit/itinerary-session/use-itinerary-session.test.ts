/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import { useItinerarySession } from "../../../src/features/itinerary-session/use-itinerary-session";
import { SEED, makeRuntime } from "./fixtures";

describe("useItinerarySession", () => {
  it("subscribes to the Session and returns the same Agent-Bridge surface", () => {
    const { ports } = makeRuntime();
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED });
    const { result, unmount } = renderHook(() => useItinerarySession(session));
    expect(result.current).toBe(session);
    expect(result.current.snapshot().sessionId).toBe("s-1");
    unmount();
    session.dispose();
  });
});
