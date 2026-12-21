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
import { afterEach, describe, expect, it } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import { AgentBridgeHost } from "../../../src/components/workbench/AgentBridgeHost";
import { workbenchCopyFor } from "../../../src/components/workbench/workbench-copy";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import { createMemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { DRAFT, makeRuntime } from "../itinerary-session/fixtures";
import { firstOf, flush, renderHost, streamingGatewayOf } from "./host-harness";

afterEach(cleanup);

const GUIDANCE_PARTS: readonly SessionStreamPartV2[] = [
  { type: "fox_stage", stage: "recognizing" },
  { type: "micro_block", block: { kind: "ClarifyChoiceChips", question: "Which day?", choices: [{ id: "sat", label: "Saturday" }, { id: "sun", label: "Sunday" }] } },
];

describe("stream-driven guidance", () => {
  it("fox stages drive the guidance strip text", async () => {
    const { session } = renderHost({ streamParts: GUIDANCE_PARTS });
    const copy = workbenchCopyFor("en");
    await waitFor(() => {
      const statuses = screen.getAllByRole("status");
      expect(statuses.some((status) => status.textContent.includes(copy.guidanceRecognizing))).toBe(true);
    });
    session.dispose();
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

  it("the composer unlocks once a streamed draft settles the turn", async () => {
    const { session } = renderHost({ streamParts: [DRAFT] });
    await waitFor(() => { expect(session.snapshot().turnActive).not.toBe(true); });
    await flush();
    const input = firstOf(screen.getAllByRole("textbox", { name: "Ask the fox" })) as HTMLTextAreaElement;
    expect(input.disabled).toBe(false);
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
