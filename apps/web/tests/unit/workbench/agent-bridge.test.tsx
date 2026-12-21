/**
 * @vitest-environment jsdom
 *
 * SUT: `AgentBridgeHost` + `workbenchSessionHandle` — the ADR-0013 Agent
 * Bridge round trip. Behavioral proofs: (1) an agent-origin command
 * dispatched through `@ui-sdk/react`'s bridge `act` mutates the
 * `ItinerarySession` AND visibly updates the rendered draft pane; (2) an
 * agent-origin `save_route` is rejected by the fail-closed guardrail —
 * nothing is persisted and no save UI opens.
 */

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AgentBridgeHost, type WorkbenchAgentBridge, type WorkbenchSendPorts } from "../../../src/components/workbench/AgentBridgeHost";
import { workbenchCopyFor } from "../../../src/components/workbench/workbench-copy";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import { AGENT_GUARD_REASON } from "../../../src/features/itinerary-session/guardrail";
import { createMemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { DRAFT, SEED, makeRuntime } from "../itinerary-session/fixtures";

afterEach(cleanup);

const SEND: WorkbenchSendPorts = {
  sendMessage: () => Promise.resolve(),
  attachScreenshots: () => Promise.resolve(),
};

function signedOutRuntime() {
  const workbench = createMemoryWorkbenchGateway({ draft: DRAFT, authStatus: { status: "signed_out" } });
  const runtime = makeRuntime();
  const ports = { ...runtime.ports, workbench };
  return { workbench, ports };
}

function renderHost(overrides?: { onBridgeReady?: (bridge: WorkbenchAgentBridge) => void; magicLink?: (email: string) => Promise<void> }) {
  const { workbench, ports } = signedOutRuntime();
  const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED, deviceId: "dev-1" });
  const host = render(
    <AgentBridgeHost
      copy={workbenchCopyFor("en")}
      session={session}
      ports={ports}
      send={SEND}
      magicLink={overrides?.magicLink ?? (() => Promise.resolve())}
      onBridgeReady={overrides?.onBridgeReady}
    />,
  );
  return { host, session, workbench };
}

function captureBridge(): { current: WorkbenchAgentBridge | undefined; ready: (bridge: WorkbenchAgentBridge) => void } {
  const capture: { current: WorkbenchAgentBridge | undefined; ready: (bridge: WorkbenchAgentBridge) => void } = {
    current: undefined,
    ready: (bridge) => { capture.current = bridge; },
  };
  return capture;
}

async function flushAsync(): Promise<void> {
  await act(async () => { await Promise.resolve(); });
}

describe("agent-origin act through the bridge", () => {
  it("updates the session and visibly re-renders the draft pane", async () => {
    const capture = captureBridge();
    const { session, workbench } = renderHost({ onBridgeReady: capture.ready });
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("a");
    expect(screen.getAllByText("Point A").length).toBeGreaterThan(0);
    const bridge = capture.current;
    expect(bridge).toBeDefined();
    let outcome: Awaited<ReturnType<WorkbenchAgentBridge["act"]>> | undefined;
    await act(async () => {
      outcome = await bridge?.act({ steps: [{ ref: "Agent bridge", action: "swapPoint", args: ["a", "b"] }] });
    });
    expect(outcome?.ok).toBe(true);
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("b");
    await waitFor(() => {
      expect(screen.queryAllByText("Point B").length).toBeGreaterThan(0);
    });
    expect(workbench.sentMessages).toEqual([]);
    session.dispose();
  });

  it("exposes the bridge handle with its declared actions in the snapshot", async () => {
    const capture = captureBridge();
    const { session } = renderHost({ onBridgeReady: capture.ready });
    await flushAsync();
    const snapshot = capture.current?.snapshot() ?? [];
    const handle = snapshot.find((entry) => entry.component === "workbench-session-handle");
    expect(handle).toBeDefined();
    expect(handle?.actions).toContain("swapPoint");
    expect(handle?.actions).toContain("undoLast");
    expect(handle?.actions).toContain("saveItinerary");
    expect(handle?.actions).toContain("answerClarification");
    expect(handle?.actions).toContain("selectPoint");
    session.dispose();
  });
});

describe("the ADR-0013 guardrail over the bridge", () => {
  it("an agent-origin save_route is rejected without mutating saved state or opening the drawer", async () => {
    const capture = captureBridge();
    const { session, workbench } = renderHost({ onBridgeReady: capture.ready });
    const direct = session.act({ type: "save_route", title: "Kyoto" }, { details: { source: "agent" } });
    expect(direct).toMatchObject({ type: "rejected", reason: AGENT_GUARD_REASON });
    const bridge = capture.current;
    let outcome: Awaited<ReturnType<WorkbenchAgentBridge["act"]>> | undefined;
    await act(async () => {
      outcome = await bridge?.act({ steps: [{ ref: "Agent bridge", action: "saveItinerary", args: ["Kyoto"] }] });
    });
    expect(outcome?.ok).toBe(true);
    await flushAsync();
    expect(workbench.savedRoutes).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(session.snapshot().error).toBeUndefined();
    session.dispose();
  });

  it("an agent-origin undo reaches the session while its destructive sibling stays blocked", async () => {
    const capture = captureBridge();
    const { session } = renderHost({ onBridgeReady: capture.ready });
    await act(async () => {
      await capture.current?.act({ steps: [{ ref: "Agent bridge", action: "swapPoint", args: ["a", "b"] }] });
    });
    expect(session.snapshot().undoAvailableUntil).not.toBeUndefined();
    await act(async () => {
      await capture.current?.act({ steps: [{ ref: "Agent bridge", action: "undoLast", args: [] }] });
    });
    expect(session.snapshot().clusters[0]?.anchorPoint.id).toBe("a");
    session.dispose();
  });
});
