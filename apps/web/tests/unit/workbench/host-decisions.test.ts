/**
 * SUT: the pure decision functions of `AgentBridgeHost` — how session
 * stage, error posture and the open drawer map onto the fox guidance strip
 * and the busy gate. Behavioral contracts: error wins over everything; the
 * drawer opening means a save is in flight; busy blocks interaction only
 * while the fox is upstream of ANY draft (no clusters yet).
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

  it("the fox stages map onto working guidance", () => {
    expect(guidanceOf(sessionViewOf({ stage: "recognizing", clusters: [] }), false)).toBe("guidanceRecognizing");
    expect(guidanceOf(sessionViewOf({ stage: "planning", clusters: [] }), false)).toBe("guidancePlanning");
    expect(guidanceOf(sessionViewOf({ stage: "curating" }), false)).toBe("guidanceCurating");
  });

  it("settled with clusters is draft-ready; settled empty is idle", () => {
    expect(guidanceOf(sessionViewOf({ stage: "settled" }), false)).toBe("guidanceDraftReady");
    expect(guidanceOf(sessionViewOf({ stage: "settled", clusters: [] }), false)).toBe("guidanceIdle");
  });
});

describe("hostBusy", () => {
  it("an error never blocks interaction", () => {
    expect(hostBusy(sessionViewOf({ error: "upstream_unavailable", clusters: [] }))).toBe(false);
  });

  it("the fox working upstream of any draft blocks interaction", () => {
    expect(hostBusy(sessionViewOf({ stage: "curating", clusters: [] }))).toBe(true);
  });

  it("clusters unlock editing and saving while refinement continues", () => {
    expect(hostBusy(sessionViewOf({ stage: "curating" }))).toBe(false);
  });

  it("settled without clusters is not busy", () => {
    expect(hostBusy(sessionViewOf({ stage: "settled", clusters: [] }))).toBe(false);
  });
});
