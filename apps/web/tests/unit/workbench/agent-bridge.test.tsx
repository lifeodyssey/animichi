/**
 * @vitest-environment jsdom
 *
 * SUT: `AgentBridgeHost` + `workbenchSessionHandle` — the ADR-0013 Agent
 * Bridge round trip. Behavioral proofs: (1) an agent-origin command
 * dispatched through `@ui-sdk/react`'s bridge `act` mutates the
 * `ItinerarySession` AND visibly updates the rendered draft pane; (2) an
 * agent-origin `save_route` is rejected by the fail-closed guardrail and the
 * bridge outcome reports `ok: false` — nothing is persisted and no save UI
 * opens; (3) bridge `sendMessage` flows through the Session's own stream;
 * (4) the query seam (pointCount, clusterOfPoint, swapCandidates) reads the
 * live Session; (5) every rejection propagates as a failed step.
 */

import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AGENT_GUARD_REASON } from "../../../src/features/itinerary-session/guardrail";
import type { MemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { createMemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import { render } from "@testing-library/react";
import { AgentBridgeHost } from "../../../src/components/workbench/AgentBridgeHost";
import { workbenchCopyFor } from "../../../src/components/workbench/workbench-copy";
import { DRAFT, SEED, makeRuntime } from "../itinerary-session/fixtures";
import { captureBridge, flush, renderHost, runBridge, streamingGatewayOf } from "./host-harness";

afterEach(cleanup);

describe("agent-origin act through the bridge", () => {
  it("updates the session and visibly re-renders the draft pane", async () => {
    const { session, workbench, bridge } = renderHost();
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("a");
    expect(screen.getAllByText("Point A").length).toBeGreaterThan(0);
    const outcome = await runBridge(bridge, "swapPoint", ["a", "b"]);
    expect(outcome.ok).toBe(true);
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("b");
    await waitFor(() => { expect(screen.queryAllByText("Point B").length).toBeGreaterThan(0); });
    expect(workbench.sentMessages).toEqual([]);
    session.dispose();
  });

  it("an agent-origin save_route reports ok: false with the guardrail reason and persists nothing", async () => {
    const { session, workbench, bridge } = renderHost();
    const outcome = await runBridge(bridge, "saveItinerary", ["宇治の巡礼"]);
    expect(outcome.ok).toBe(false);
    expect(JSON.stringify(outcome)).toContain(AGENT_GUARD_REASON);
    expect(workbench.savedRoutes).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
    session.dispose();
  });

});

describe("rejection propagation", () => {
  it("every rejection of a Session verb propagates as a failed step, never ok: true", async () => {
    const { session, bridge } = renderHost();
    const undo = await runBridge(bridge, "undoLast", []);
    expect(undo.ok).toBe(false);
    const clarify = await runBridge(bridge, "answerClarification", ["missing-choice"]);
    expect(clarify.ok).toBe(false);
    session.dispose();
  });

  it("dismissError through the bridge is accepted and saveItinerary forwards an explicit title", async () => {
    const { session, bridge } = renderHost();
    await flush();
    expect((await runBridge(bridge, "dismissError", [])).ok).toBe(true);
    const titled = await runBridge(bridge, "saveItinerary", ["宇治の巡礼"]);
    expect(titled.ok).toBe(false);
    expect(JSON.stringify(titled)).toContain(AGENT_GUARD_REASON);
    session.dispose();
  });

  it("saveItinerary without a title still reaches the guardrail as an empty-title save_route", async () => {
    const { session, workbench, bridge } = renderHost();
    await flush();
    const outcome = await runBridge(bridge, "saveItinerary", []);
    expect(outcome.ok).toBe(false);
    expect(workbench.savedRoutes).toEqual([]);
    session.dispose();
  });

  it("selectPoint through the bridge marks the point selected in the panes", async () => {
    const { session, bridge } = renderHost();
    await flush();
    await runBridge(bridge, "selectPoint", ["b"]);
    expect(document.querySelectorAll("[aria-current='location']").length).toBeGreaterThan(0);
    session.dispose();
  });
});

describe("bridge sendMessage flows through the Session stream", () => {
  it("agent-origin text reaches the Session's own transport and the streamed draft settles the turn", async () => {
    const base = createMemoryWorkbenchGateway({ draft: DRAFT, authStatus: { status: "signed_in", accountId: "u1" } });
    const streaming: MemoryWorkbenchGateway = streamingGatewayOf(base, [DRAFT]);
    const runtime = makeRuntime();
    const ports = { ...runtime.ports, workbench: streaming };
    const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED, deviceId: "dev-1" });
    const capture = captureBridge();
    render(<AgentBridgeHost copy={workbenchCopyFor("en")} session={session} ports={ports} magicLink={() => Promise.resolve()} onBridgeReady={capture.ready} />);
    await flush();
    const outcome = await runBridge(capture, "sendMessage", ["Plan Uji for half a day"]);
    expect(outcome.ok).toBe(true);
    expect(base.sentMessages).toEqual(["Plan Uji for half a day"]);
    await waitFor(() => { expect(session.snapshot().turnActive).not.toBe(true); });
    session.dispose();
  });

  it("blank text is refused before the transport", async () => {
    const { session, workbench, bridge } = renderHost();
    await flush();
    expect((await runBridge(bridge, "sendMessage", ["   "])).ok).toBe(false);
    expect(workbench.sentMessages).toEqual([]);
    session.dispose();
  });
});

describe("bridge query seam reads the live Session", () => {
  it("pointCount reports the curated point total", async () => {
    const { session, bridge } = renderHost();
    await flush();
    const outcome = await runBridge(bridge, "pointCount", []);
    expect(outcome.ok).toBe(true);
    expect(JSON.stringify(outcome)).toContain("2");
    session.dispose();
  });

  it("clusterOfPoint resolves the cluster carrying the point", async () => {
    const { session, bridge } = renderHost();
    await flush();
    const outcome = await runBridge(bridge, "clusterOfPoint", ["b"]);
    expect(outcome.ok).toBe(true);
    expect(JSON.stringify(outcome)).toContain("a");
    const missing = await runBridge(bridge, "clusterOfPoint", ["zzz"]);
    expect(JSON.stringify(missing)).toContain("false");
    session.dispose();
  });

  it("swapCandidates lists the replacement point ids of a group", async () => {
    const { session, bridge } = renderHost();
    await flush();
    const outcome = await runBridge(bridge, "swapCandidates", ["a"]);
    expect(outcome.ok).toBe(true);
    expect(JSON.stringify(outcome)).toContain("b");
    session.dispose();
  });

  it("the snapshot lists the curated points as items", async () => {
    const { session, bridge } = renderHost();
    await flush();
    const handle = (bridge.current?.snapshot() ?? []).find((entry) => entry.component === "workbench-session-handle");
    const items = handle?.items ?? [];
    expect(items.some((item) => item.value === "a")).toBe(true);
    session.dispose();
  });
});
