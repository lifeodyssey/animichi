/**
 * @vitest-environment jsdom
 *
 * SUT: `AgentBridgeHost` stream-driven behavior — guidance strip posture
 * and the B1 unified transport. Behavioral contracts: fox stages and
 * streamed micro-blocks drive the visible guidance and transcript; a
 * terminal stream error surfaces the error guidance; and the composer
 * message flows through the SAME stream transport the Session consumes —
 * the streamed response parts visibly update the Draft pane, proving the
 * send path is not a detached second stream.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import { AgentBridgeHost } from "../../../src/components/workbench/AgentBridgeHost";
import { workbenchCopyFor } from "../../../src/components/workbench/workbench-copy";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import { createMemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { DRAFT, makeRuntime } from "../itinerary-session/fixtures";
import { firstOf, flush, renderHost, streamingGatewayOf } from "./host-harness";

afterEach(cleanup);

/* Pre-warming the renderer module is the honest fix for the lazy chunk's
 * cold-import cost: the dynamic import resolves once, before any test, so
 * the first paint inside the test is a microtask hop instead of a module
 * load — and the default polling window is honest again. */
beforeAll(async () => {
  await import("../../../src/features/micro-blocks/MicroBlockRenderer");
});

const GUIDANCE_PARTS: readonly SessionStreamPartV2[] = [
  { type: "fox_stage", stage: "recognizing" },
  { type: "micro_block", block: { kind: "ClarifyChoiceChips", question: "Which day?", choices: [{ id: "sat", label: "Saturday" }, { id: "sun", label: "Sunday" }] } },
];

function composerInput(): HTMLTextAreaElement {
  return firstOf(screen.getAllByRole("textbox", { name: "Ask the fox" })) as HTMLTextAreaElement;
}

/* A stream transport whose send blocks until `release` — the honest model of
 * a slow edge response: the composer must lock for exactly that window. */
function deferredSendHarness() {
  const base = createMemoryWorkbenchGateway({ authStatus: { status: "signed_in", accountId: "u1" } });
  let releaseSend: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => { releaseSend = resolve; });
  const transport = { parts: noParts(), send: async (text: string) => { base.sentMessages.push(text); await gate; }, close: () => undefined };
  const deferred = Object.create(base, { openSessionStream: { value: () => Promise.resolve(transport) } }) as typeof base;
  const runtime = makeRuntime();
  const ports = { ...runtime.ports, workbench: deferred };
  const session = createItinerarySession({ sessionId: "s-lock", ports, deviceId: "dev-1" });
  render(<AgentBridgeHost copy={workbenchCopyFor("en")} session={session} ports={ports} magicLink={() => Promise.resolve()} />);
  const release = (): void => {
    if (releaseSend === undefined) throw new Error("send never started");
    releaseSend();
  };
  return { base, session, release };
}

function noParts(): AsyncIterable<SessionStreamPartV2> {
  const end = (): Promise<IteratorResult<SessionStreamPartV2>> => Promise.resolve({ done: true, value: undefined as never });
  return { [Symbol.asyncIterator]() { return { next: end }; } };
}

describe("stream-driven guidance", () => {
  it("replayed fox stages without an active turn never pulse working guidance — the micro-blocks still render", async () => {
    /* The GET replay of a settled session can carry `recognizing`; the strip
     * must stay at rest posture while the transcript still gains the blocks. */
    const { session } = renderHost({ streamParts: GUIDANCE_PARTS, unseeded: true });
    await waitFor(() => { expect(document.querySelector("[data-micro-block='ClarifyChoiceChips']")).not.toBeNull(); });
    const copy = workbenchCopyFor("en");
    const statuses = screen.getAllByRole("status");
    expect(statuses.some((status) => status.textContent.includes(copy.guidanceRecognizing))).toBe(false);
    expect(statuses.some((status) => status.textContent.includes(copy.guidanceIdle))).toBe(true);
    session.dispose();
  });

});

describe("in-turn working guidance", () => {
  it("an in-flight send shows working guidance, then settles to rest", async () => {
    const harness = deferredSendHarness();
    await flush();
    const copy = workbenchCopyFor("en");
    const input = firstOf(screen.getAllByRole("textbox", { name: "Ask the fox" }));
    await userEvent.type(input, "working posture{Enter}");
    await waitFor(() => {
      const statuses = screen.getAllByRole("status");
      expect(statuses.some((status) => status.textContent.includes(copy.guidanceRecognizing))).toBe(true);
    });
    harness.release();
    await waitFor(() => { expect(composerInput().disabled).toBe(false); });
    const settled = screen.getAllByRole("status");
    expect(settled.some((status) => status.textContent.includes(copy.guidanceRecognizing))).toBe(false);
    expect(settled.some((status) => status.textContent.includes(copy.guidancePlanning))).toBe(false);
    harness.session.dispose();
  });

  it("a terminal stream error renders the error guidance tone", async () => {
    const parts: readonly SessionStreamPartV2[] = [
      { type: "session_error", code: "internal", message: "boom", retryable: false },
    ];
    const { session } = renderHost({ streamParts: parts });
    await waitFor(() => { expect(session.snapshot().error).toBe("internal"); });
    const copy = workbenchCopyFor("en");
    const statuses = screen.getAllByRole("status");
    expect(statuses.some((status) => status.textContent.includes(copy.guidanceError))).toBe(true);
    session.dispose();
  });

  it("the composer locks while a send is in flight and unlocks when the deferred response lands", async () => {
    const harness = deferredSendHarness();
    await flush();
    const input = firstOf(screen.getAllByRole("textbox", { name: "Ask the fox" }));
    await userEvent.type(input, "locked test{Enter}");
    await waitFor(() => { expect(composerInput().disabled).toBe(true); });
    harness.release();
    await waitFor(() => { expect(composerInput().disabled).toBe(false); });
    harness.session.dispose();
  });

});

describe("fox_stage-only settlement", () => {
  it("the composer unlocks after a fox_stage-only response — the production text-only reply", async () => {
    const base = createMemoryWorkbenchGateway({ authStatus: { status: "signed_in", accountId: "u1" } });
    const streaming = streamingGatewayOf(base, [{ type: "fox_stage", stage: "planning" }]);
    const runtime = makeRuntime();
    const ports = { ...runtime.ports, workbench: streaming };
    const session = createItinerarySession({ sessionId: "s-fox", ports, deviceId: "dev-1" });
    render(<AgentBridgeHost copy={workbenchCopyFor("en")} session={session} ports={ports} magicLink={() => Promise.resolve()} />);
    await flush();
    const input = firstOf(screen.getAllByRole("textbox", { name: "Ask the fox" }));
    await userEvent.type(input, "fox stage only{Enter}");
    await waitFor(() => { expect(base.sentMessages).toEqual(["fox stage only"]); });
    await waitFor(() => { expect((firstOf(screen.getAllByRole("textbox", { name: "Ask the fox" })) as HTMLTextAreaElement).disabled).toBe(false); });
    expect(session.snapshot().turnActive).not.toBe(true);
    /* The settled turn must not leave the strip pulsing a working stage. */
    const copy = workbenchCopyFor("en");
    const statuses = screen.getAllByRole("status");
    expect(statuses.some((status) => status.textContent.includes(copy.guidancePlanning))).toBe(false);
    expect(statuses.some((status) => status.textContent.includes(copy.guidanceRecognizing))).toBe(false);
    expect(statuses.some((status) => status.textContent.includes(copy.guidanceIdle))).toBe(true);
    session.dispose();
  });
});

describe("B1 unified transport — composer sends stream into the Draft pane", () => {
  it("a composer message round-trips: sent once, response draft visibly lands in the Draft pane", async () => {
    const base = createMemoryWorkbenchGateway({ authStatus: { status: "signed_in", accountId: "u1" } });
    const streaming = streamingGatewayOf(base, [DRAFT]);
    const openCalls: string[] = [];
    const counted = Object.create(streaming, {
      openSessionStream: {
        value: (sessionId: string, signal?: AbortSignal) => {
          openCalls.push(sessionId);
          return streaming.openSessionStream(sessionId, signal);
        },
      },
    }) as typeof streaming;
    const runtime = makeRuntime();
    const ports = { ...runtime.ports, workbench: counted };
    const session = createItinerarySession({ sessionId: "s-uni", ports, deviceId: "dev-1" });
    render(<AgentBridgeHost copy={workbenchCopyFor("en")} session={session} ports={ports} magicLink={() => Promise.resolve()} />);
    await flush();
    expect(screen.queryAllByText("Point A").length).toBe(0);
    const input = firstOf(screen.getAllByRole("textbox", { name: "Ask the fox" }));
    await userEvent.type(input, "half day please{Enter}");
    await waitFor(() => { expect(base.sentMessages).toEqual(["half day please"]); });
    await waitFor(() => { expect(session.snapshot().stage).toBe("settled"); });
    await waitFor(() => { expect(screen.queryAllByText("Point A").length).toBeGreaterThan(0); });
    expect(openCalls.length).toBe(1);
    session.dispose();
  });
});
