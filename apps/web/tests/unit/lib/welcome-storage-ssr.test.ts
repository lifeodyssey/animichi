/**
 * @vitest-environment node
 *
 * SUT: `welcome-storage` SSR determinism — without a window every read is
 * false and every write is a no-op, so server renders and client hydration
 * agree on the curtain posture.
 */
import { describe, expect, it } from "vitest";
import { hasSeenWelcome, isWelcomePinned, markWelcomeSeen } from "../../../src/lib/welcome-storage";

describe("welcome-storage under SSR", () => {
  it("hasSeenWelcome reads false without a window", () => {
    expect(hasSeenWelcome()).toBe(false);
  });

  it("markWelcomeSeen is a no-op without a window", () => {
    expect(() => { markWelcomeSeen(); }).not.toThrow();
  });

  it("isWelcomePinned reads the param alone without a window", () => {
    expect(isWelcomePinned(undefined)).toBe(false);
    expect(isWelcomePinned("1")).toBe(true);
    expect(isWelcomePinned(1)).toBe(true);
  });
});
