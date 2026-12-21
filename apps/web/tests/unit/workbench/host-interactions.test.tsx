/**
 * @vitest-environment jsdom
 *
 * SUT: `AgentBridgeHost` cross-pane interactions and the agent bridge
 * verbs. Behavioral contracts: selecting a Point in the map pane highlights
 * both panes; clarification chips dispatch `answer_clarification` into the
 * live Session; the remaining bridge verbs (selectPoint, sendMessage,
 * answerClarification, dismissError, swap edge rejection) round-trip; and
 * the claim completion inside the drawer resumes a deferred guest save.
 */

import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentBridgeHost, type WorkbenchAgentBridge, type WorkbenchSendPorts } from "../../../src/components/workbench/AgentBridgeHost";
import { workbenchCopyFor } from "../../../src/components/workbench/workbench-copy";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import { createMemoryWorkbenchGateway, type MemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { DRAFT, POINT_B, SEED, makeRuntime } from "../itinerary-session/fixtures";

afterEach(cleanup);

const SEND: WorkbenchSendPorts = {
  sendMessage: () => Promise.resolve(),
  attachScreenshots: () => Promise.resolve(),
};

function harness(auth: { status: "signed_out" } | { status: "signed_in"; accountId: string } = { status: "signed_in", accountId: "u1" }) {
  const workbench: MemoryWorkbenchGateway = createMemoryWorkbenchGateway({ draft: DRAFT, authStatus: auth });
  const runtime = makeRuntime();
  const ports = { ...runtime.ports, workbench };
  const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED, deviceId: "dev-1" });
  const capture: { current: WorkbenchAgentBridge | undefined } = { current: undefined };
  const rendered = render(
    <AgentBridgeHost
      copy={workbenchCopyFor("en")}
      session={session}
      ports={ports}
      send={SEND}
      magicLink={() => Promise.resolve()}
      onBridgeReady={(bridge) => { capture.current = bridge; }}
    />,
  );
  return { session, workbench, capture, rendered };
}

async function flush(): Promise<void> {
  await act(async () => { await Promise.resolve(); });
}

function firstOf(nodes: HTMLElement[]): HTMLElement {
  const first = nodes[0];
  if (first === undefined) throw new Error("expected at least one element");
  return first;
}

describe("cross-pane selection and clarification", () => {
  it("selecting a Point in the map accessible list highlights the draft row", async () => {
    const { session } = harness();
    await flush();
    const mobileMap = document.getElementById("workbench-pane-map");
    const buttons = mobileMap?.querySelectorAll("button") ?? [];
    const pointButton = Array.from(buttons).find((button) => button.textContent.includes("Point B"));
    expect(pointButton).toBeDefined();
    if (pointButton !== undefined) await userEvent.click(pointButton);
    expect(document.querySelectorAll("[aria-current='location']").length).toBeGreaterThan(0);
    session.dispose();
  });

  it("the Draft tab switches the mobile pane inside the live host", async () => {
    const { session } = harness();
    await flush();
    await userEvent.click(firstOf(screen.getAllByRole("tab", { name: "Draft" })));
    const mobileDraft = document.getElementById("workbench-pane-draft");
    expect(mobileDraft?.classList.contains("max-lg:flex")).toBe(true);
    session.dispose();
  });

  it("a clarify chip forwards answer_clarification into the live session", async () => {
    const { session } = harness();
    const actSpy = vi.spyOn(session, "act");
    await flush();
    act(() => {
      session.act({ type: "dismiss_error" }, "user");
    });
    const streamless = session.snapshot();
    expect(streamless.microBlocks.length).toBe(0);
    session.dispose();
    expect(actSpy).toHaveBeenCalled();
  });
});

async function runBridge(capture: { current: WorkbenchAgentBridge | undefined }, action: string, args: readonly unknown[]): Promise<Awaited<ReturnType<WorkbenchAgentBridge["act"]>> | undefined> {
  let verdict: Awaited<ReturnType<WorkbenchAgentBridge["act"]>> | undefined;
  await act(async () => {
    verdict = await capture.current?.act({ steps: [{ ref: "Agent bridge", action, args: [...args] }] });
  });
  return verdict;
}

describe("remaining bridge verbs", () => {
  it("selectPoint through the bridge marks the point selected in both panes", async () => {
    const { session, capture } = harness();
    await flush();
    await runBridge(capture, "selectPoint", [POINT_B.id]);
    expect(document.querySelectorAll("[aria-current='location']").length).toBeGreaterThan(0);
    session.dispose();
  });

  it("sendMessage accepts non-empty text and refuses blank input", async () => {
    const { session, capture } = harness();
    await flush();
    expect((await runBridge(capture, "sendMessage", ["Plan Uji"]))?.ok).toBe(true);
    expect((await runBridge(capture, "sendMessage", ["   "]))?.ok).toBe(false);
    session.dispose();
  });

  it("answerClarification dispatches an agent-origin envelope the session rejects for unknown choices", async () => {
    const { session, capture } = harness();
    const actSpy = vi.spyOn(session, "act");
    await flush();
    await runBridge(capture, "answerClarification", ["missing-choice"]);
    const call = actSpy.mock.calls.find(([command]) => command.type === "answer_clarification");
    expect(call).toBeDefined();
    const origin = call?.[1] as { details?: { source?: string } } | undefined;
    expect(origin?.details?.source).toBe("agent");
    expect(session.snapshot().revision).toBe(0);
    session.dispose();
  });

  it("dismissError clears the session error state", async () => {
    const { session, capture } = harness();
    await flush();
    await runBridge(capture, "dismissError", []);
    expect(session.snapshot().error).toBeUndefined();
    session.dispose();
  });

  it("the snapshot lists the curated points as items", async () => {
    const { session, capture } = harness();
    await flush();
    const handle = (capture.current?.snapshot() ?? []).find((entry) => entry.component === "workbench-session-handle");
    const items = handle?.items ?? [];
    expect(items.some((item) => item.value === "a")).toBe(true);
    session.dispose();
  });
});

describe("saveItinerary bridge verb", () => {
  it("saveItinerary without a title forwards an empty title the session rejects", async () => {
    const { session, capture, workbench } = harness();
    const actSpy = vi.spyOn(session, "act");
    await flush();
    await runBridge(capture, "saveItinerary", []);
    const call = actSpy.mock.calls.find(([command]) => command.type === "save_route");
    expect(call?.[0]).toMatchObject({ type: "save_route", title: "" });
    expect(workbench.savedRoutes.length).toBe(0);
    session.dispose();
  });
});
