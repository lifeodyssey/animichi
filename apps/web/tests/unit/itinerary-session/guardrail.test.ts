import { describe, expect, it, vi } from "vitest";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import { AGENT_GUARD_REASON, isAgentBlocked, parseOriginSource } from "../../../src/features/itinerary-session/guardrail";
import { SEED, makeRuntime } from "./fixtures";

const SPOOFED_ORIGINS: readonly unknown[] = [
  "agent",
  { source: "agent" },
  { details: { source: "agent" } },
  { source: "user", details: { source: "agent" } },
  undefined,
  null,
  {},
  "host",
  { source: "host" },
  { details: { source: "host" } },
  "other",
];

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

describe("itinerary-session fail-closed origin guardrail", () => {
  it("parses user, agent and host strings or nested origin envelopes", () => {
    expect(parseOriginSource("user")).toBe("user");
    expect(parseOriginSource({ source: "user" })).toBe("user");
    expect(parseOriginSource({ details: { source: "user" } })).toBe("user");
    expect(parseOriginSource({ source: "agent" })).toBe("agent");
    expect(parseOriginSource({ details: { source: "agent" } })).toBe("agent");
    expect(parseOriginSource({ source: "user", details: { source: "agent" } })).toBe("unknown");
    expect(parseOriginSource(undefined)).toBe("unknown");
  });

  it("blocks every non-user origin from save, delete and retainExif", () => {
    for (const origin of SPOOFED_ORIGINS) {
      expect(isAgentBlocked(origin, "save")).toBe(true);
      expect(isAgentBlocked(origin, "delete")).toBe(true);
      expect(isAgentBlocked(origin, "retainExif")).toBe(true);
      expect(isAgentBlocked(origin, "save_route")).toBe(true);
    }
    expect(isAgentBlocked({ details: { source: "user" } }, "save_route")).toBe(false);
  });

  it("blocks the snake_case and camelCase spellings of the same intents", () => {
    const blocked = [
      "save_route", "saveRoute", "save_itinerary", "saveItinerary", "delete_saved_route",
      "deleteSavedRoute", "retain_exif", "save", "delete", "retainExif",
    ];
    for (const commandType of blocked) {
      expect(isAgentBlocked({ details: { source: "agent" } }, commandType)).toBe(true);
      expect(isAgentBlocked(undefined, commandType)).toBe(true);
    }
    expect(isAgentBlocked({ details: { source: "agent" } }, "undo")).toBe(false);
    expect(isAgentBlocked({ details: { source: "agent" } }, "swap_anchor")).toBe(false);
    expect(isAgentBlocked({ details: { source: "agent" } }, "answer_clarification")).toBe(false);
  });

});

describe("spoofed-origin save rejection", () => {
  it("rejects spoofed save_route origins with zero claim or save side effects", async () => {
    for (const origin of SPOOFED_ORIGINS) {
      const { ports, workbench } = makeRuntime();
      const claimSpy = vi.spyOn(workbench, "claimGuestDraft");
      const saveSpy = vi.spyOn(workbench, "saveRoute");
      const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED, deviceId: "dev-1" });
      const result = session.act({ type: "save_route", title: "Kyoto" }, origin as never);
      expect(result).toMatchObject({ type: "rejected", reason: AGENT_GUARD_REASON });
      await flush();
      expect(claimSpy).not.toHaveBeenCalled();
      expect(saveSpy).not.toHaveBeenCalled();
      expect(workbench.savedRoutes).toEqual([]);
      session.dispose();
    }
  });

  it("accepts an explicitly verified user origin", async () => {
    const { ports, workbench } = makeRuntime();
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED, deviceId: "dev-1" });
    expect(session.act({ type: "save_route", title: "Kyoto" }, { details: { source: "user" } })).toMatchObject({ type: "accepted" });
    await vi.waitFor(() => { expect(workbench.savedRoutes).toHaveLength(1); });
    session.dispose();
  });
});
