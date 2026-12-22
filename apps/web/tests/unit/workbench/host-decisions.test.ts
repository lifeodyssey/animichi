/**
 * SUT: the pure decision functions of `AgentBridgeHost` — how session
 * stage, error posture and the open drawer map onto the fox guidance strip
 * and the busy gate. Behavioral contracts: error wins over everything; the
 * drawer opening means a save is in flight; busy follows the Session's
 * honest `turnActive` signal exactly — the composer is never locked by the
 * replay posture of a fresh stream (B3).
 */

import { describe, expect, it } from "vitest";
import { guidanceOf, hostBusy } from "../../../src/components/workbench/AgentBridgeHost";
import { sessionViewOf } from "../../../src/features/pilgrimage-stage/stories-fixtures";

describe("guidanceOf", () => {
  it("error wins over every other posture", () => {
    expect(guidanceOf(sessionViewOf({ error: "upstream_unavailable" }), false)).toBe("guidanceError");
    expect(guidanceOf(sessionViewOf({ error: "internal" }), true)).toBe("guidanceError");
  });

  it("an open drawer means saving is in flight", () => {
    expect(guidanceOf(sessionViewOf(), true)).toBe("guidanceSaving");
  });

  it("the fox stages map onto working guidance while a turn is in flight", () => {
    expect(guidanceOf(sessionViewOf({ stage: "recognizing", turnActive: true, clusters: [] }), false)).toBe("guidanceRecognizing");
    expect(guidanceOf(sessionViewOf({ stage: "planning", turnActive: true, clusters: [] }), false)).toBe("guidancePlanning");
    expect(guidanceOf(sessionViewOf({ stage: "curating", turnActive: true }), false)).toBe("guidanceCurating");
  });

  it("an in-flight turn on an out-of-band stage falls back to the rest posture", () => {
    expect(guidanceOf(sessionViewOf({ stage: "idle", turnActive: true, clusters: [] }), false)).toBe("guidanceIdle");
    expect(guidanceOf(sessionViewOf({ stage: "settled", turnActive: true }), false)).toBe("guidanceDraftReady");
  });

  it("a settled turn never shows working guidance, whatever stage it ended on", () => {
    /* The production fox_stage-only reply settles with stage 'planning': the
     * strip must not pulse "Planning the order of stops…" forever. */
    expect(guidanceOf(sessionViewOf({ stage: "planning", turnActive: false, clusters: [] }), false)).toBe("guidanceIdle");
    expect(guidanceOf(sessionViewOf({ stage: "planning", turnActive: false }), false)).toBe("guidanceDraftReady");
    expect(guidanceOf(sessionViewOf({ stage: "recognizing", clusters: [] }), false)).toBe("guidanceIdle");
  });

  it("settled with clusters is draft-ready; settled empty is idle", () => {
    expect(guidanceOf(sessionViewOf({ stage: "settled" }), false)).toBe("guidanceDraftReady");
    expect(guidanceOf(sessionViewOf({ stage: "settled", clusters: [] }), false)).toBe("guidanceIdle");
  });
});

describe("hostBusy", () => {
  it("an active turn blocks interaction, whatever the stage", () => {
    expect(hostBusy(sessionViewOf({ turnActive: true }))).toBe(true);
    expect(hostBusy(sessionViewOf({ turnActive: true, stage: "curating", clusters: [] }))).toBe(true);
  });

  it("a settled turn never blocks — not even with an error or empty clusters", () => {
    expect(hostBusy(sessionViewOf({ error: "upstream_unavailable", clusters: [] }))).toBe(false);
    expect(hostBusy(sessionViewOf({ stage: "curating" }))).toBe(false);
    expect(hostBusy(sessionViewOf({ stage: "settled", clusters: [] }))).toBe(false);
  });

  it("a fresh idle session never blocks the composer (B3)", () => {
    expect(hostBusy(sessionViewOf({ stage: "idle", clusters: [] }))).toBe(false);
  });

  it("an absent turnActive never means busy", () => {
    expect(hostBusy(sessionViewOf({ turnActive: undefined }))).toBe(false);
  });
});
