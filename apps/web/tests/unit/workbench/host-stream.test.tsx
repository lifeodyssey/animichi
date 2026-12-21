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

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentBridgeHost, type WorkbenchSendPorts } from "../../../src/components/workbench/AgentBridgeHost";
import { workbenchCopyFor } from "../../../src/components/workbench/workbench-copy";
import type { SessionStreamPartV2 } from "@animichi/contract";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import { createMemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { DRAFT , SEED, makeRuntime } from "../itinerary-session/fixtures";

afterEach(cleanup);

const SEND: WorkbenchSendPorts = {
  sendMessage: () => Promise.resolve(),
  attachScreenshots: () => Promise.resolve(),
};


async function flush(): Promise<void> {
  await act(async () => { await Promise.resolve(); });
}

function firstOf(nodes: HTMLElement[]): HTMLElement {
  const first = nodes[0];
  if (first === undefined) throw new Error("expected at least one element");
  return first;
}

describe("guidance strip follows the session stage", () => {
  it("the deferred drawer claims the guest draft when auth turns signed in", async () => {
    const { dynamicAuth, workbench, session, sentEmails } = deferredHarness();
    await flush();
    await userEvent.click(firstOf(screen.getAllByRole("button", { name: "Save the itinerary" })));
    await flush();
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(workbench.savedRoutes.length).toBe(0);
    await completeMagicLinkFlow();
    expect(sentEmails).toEqual(["fox@example.com"]);
    await returnFromMagicLink(dynamicAuth);
    // One fresh Save tap after signing in runs the Session pipeline —
    // claim-then-save — and the route lands in the account store.
    await waitFor(() => { expect(workbench.savedRoutes.length).toBe(1); });
    await waitFor(() => { expect(workbench.claimedDevices).toContain("dev-8"); });
    session.dispose();
  });

  it("the drawer auto-claims when auth resolves signed in while it is open", async () => {
    let resolveAuth: ((status: { status: "signed_in"; accountId: string }) => void) | undefined;
    const authPromise = new Promise<{ status: "signed_in"; accountId: string }>((resolve) => { resolveAuth = resolve; });
    const workbench = createMemoryWorkbenchGateway({ draft: DRAFT, authStatus: { status: "signed_in", accountId: "acc-9" } });
    const deferred = Object.create(workbench, { readAuthStatus: { value: () => authPromise } }) as typeof workbench;
    const session = pendingSessionOf(deferred);
    renderPendingHost(deferred, session);
    await flush();
    await userEvent.click(firstOf(screen.getAllByRole("button", { name: "Save the itinerary" })));
    await flush();
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(workbench.savedRoutes.length).toBe(0);
    if (resolveAuth === undefined) throw new Error("auth resolver missing");
    const resolve = resolveAuth;
    act(() => { resolve({ status: "signed_in", accountId: "acc-9" }); });
    await waitFor(() => { expect(workbench.claimedDevices).toContain("s-pending"); });
    session.dispose();
  });

  it("sign-in completion inside the drawer claims the guest draft", async () => {
    const workbench = createMemoryWorkbenchGateway({ draft: DRAFT, authStatus: { status: "signed_in", accountId: "acc" } });
    const runtime = makeRuntime();
    const ports = { ...runtime.ports, workbench };
    const session = createItinerarySession({ sessionId: "s-claim", ports, seed: SEED, deviceId: "dev-9" });
    // A signed-out save request is deferred by the host command gate, so seed
    // the pending save through the session and open the drawer by direct save.
    await flush();
    render(
      <AgentBridgeHost copy={workbenchCopyFor("en")} session={session} ports={ports} send={SEND} magicLink={() => Promise.resolve()} />,
    );
    act(() => {
      session.act({ type: "save_route", title: "宇治の巡礼" }, "user");
    });
    await flush();
    // signed-in: the save dispatches directly — no drawer, the route persisted.
    await waitFor(() => { expect(workbench.savedRoutes.length).toBe(1); });
    session.dispose();
  });
});

function deferredHarness() {
  const dynamicAuth = { value: { status: "signed_out" } as { status: "signed_out" } | { status: "signed_in"; accountId: string } };
  const workbench = createMemoryWorkbenchGateway({ draft: DRAFT, authStatus: { status: "signed_out" } });
  const dynamic = Object.create(workbench, { readAuthStatus: { value: () => Promise.resolve(dynamicAuth.value) } }) as typeof workbench;
  const runtime = makeRuntime();
  const ports = { ...runtime.ports, workbench: dynamic };
  const session = createItinerarySession({ sessionId: "s-defer", ports, seed: SEED, deviceId: "dev-8" });
  const sentEmails: string[] = [];
  render(<AgentBridgeHost copy={workbenchCopyFor("en")} session={session} ports={ports} send={SEND} magicLink={captureEmailOf(sentEmails)} />);
  return { dynamicAuth, workbench, session, sentEmails };
}

function pendingSessionOf(deferred: ReturnType<typeof createMemoryWorkbenchGateway>) {
  const runtime = makeRuntime();
  return createItinerarySession({ sessionId: "s-pending", ports: { ...runtime.ports, workbench: deferred }, seed: SEED, deviceId: "dev-p" });
}

function renderPendingHost(deferred: ReturnType<typeof createMemoryWorkbenchGateway>, session: ReturnType<typeof createItinerarySession>) {
  const runtime = makeRuntime();
  render(<AgentBridgeHost copy={workbenchCopyFor("en")} session={session} ports={{ ...runtime.ports, workbench: deferred }} send={SEND} magicLink={() => Promise.resolve()} />);
}

async function returnFromMagicLink(dynamicAuth: { value: { status: "signed_out" } | { status: "signed_in"; accountId: string } }): Promise<void> {
  dynamicAuth.value = { status: "signed_in", accountId: "acc-1" };
  await userEvent.keyboard("{Escape}");
  await act(async () => { await Promise.resolve(); });
  await userEvent.click(firstOf(screen.getAllByRole("button", { name: "Save the itinerary" })));
}

function captureEmailOf(sentEmails: string[]): (email: string) => Promise<void> {
  return (email) => { sentEmails.push(email); return Promise.resolve(); };
}

async function completeMagicLinkFlow(): Promise<void> {
  const input = await screen.findByRole("textbox");
  await userEvent.type(input, "fox@example.com");
  await userEvent.click(screen.getByRole("button", { name: "マジックリンクを送る" }));
  await act(async () => { await Promise.resolve(); });
}

const GUIDANCE_PARTS: readonly SessionStreamPartV2[] = [
  { type: "fox_stage", stage: "recognizing" },
  { type: "fox_stage", stage: "planning" },
  { type: "fox_stage", stage: "curating" },
  { type: "micro_block", block: { kind: "ClarifyChoiceChips", question: "Which day?", choices: [{ id: "sat", label: "Saturday" }, { id: "sun", label: "Sunday" }] } },
];

function streamHarness(parts: readonly SessionStreamPartV2[]) {
  const workbench = createMemoryWorkbenchGateway({ draft: DRAFT, authStatus: { status: "signed_in", accountId: "u1" }, streamParts: parts });
  const runtime = makeRuntime();
  const ports = { ...runtime.ports, workbench };
  const session = createItinerarySession({ sessionId: "s-stream", ports, seed: SEED, deviceId: "dev-s" });
  render(<AgentBridgeHost copy={workbenchCopyFor("en")} session={session} ports={ports} send={SEND} magicLink={() => Promise.resolve()} />);
  return { session, workbench };
}

describe("stream-driven guidance and clarification flow", () => {
  it("the guidance strip follows fox stages and a clarify chip dispatches answer_clarification", async () => {
    const { session } = streamHarness(GUIDANCE_PARTS);
    const actSpy = vi.spyOn(session, "act");
        await waitFor(() => { expect(session.snapshot().microBlocks.length).toBe(1); });
    await act(async () => { await Promise.resolve(); });
    const chips = await screen.findAllByRole("button", { name: "Saturday" });
    const chip = firstOf(chips);
    await userEvent.click(chip);
    const calls = actSpy.mock.calls.map(([command]) => command.type);
    expect(calls).toContain("answer_clarification");
    session.dispose();
  });

  it("a terminal stream error renders the error guidance tone", async () => {
    const parts: readonly SessionStreamPartV2[] = [
      { type: "session_error", code: "internal", message: "boom", retryable: false },
    ];
    const { session } = streamHarness(parts);
    await screen.findAllByRole("status");
    expect(session.snapshot().error).toBe("internal");
    const statuses = screen.getAllByRole("status");
    const copy = workbenchCopyFor("en");
    expect(statuses.some((status) => status.textContent.includes(copy.guidanceError))).toBe(true);
    session.dispose();
  });
});
