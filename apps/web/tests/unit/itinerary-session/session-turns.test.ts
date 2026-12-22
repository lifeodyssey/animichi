/**
 * SUT: `ItinerarySession` asynchronous turn verbs — `sendMessage`,
 * `planPoints`, `recognizeScreenshots` (B1/B2/B3). Behavioral contracts:
 * sends flow through the Session's own stream transport; a turn marks
 * `view.turnActive` honestly; failures surface in `view.error` and never
 * float unhandled; validation rejects oversized or non-image screenshots
 * before any network traffic; and a fresh unseeded session idles with the
 * composer reachable.
 */

import { describe, expect, it, vi } from "vitest";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import type { V4RuntimePorts } from "../../../src/platform/ports";
import { DRAFT, makeRuntime, streamingGatewayOf } from "./fixtures";

const USER = { details: { source: "user" as const } };

async function tick(times = 12): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

function emptyParts(): AsyncIterable<never> {
  const end = (): Promise<IteratorResult<never>> => Promise.resolve({ done: true, value: undefined as never });
  return { [Symbol.asyncIterator]() { return { next: end }; } };
}

function unseeded() {
  const { ports, workbench } = makeRuntime({ draft: DRAFT });
  const session = createItinerarySession({ sessionId: "s-turn", ports, deviceId: "dev-t" });
  return { session, ports, workbench };
}

describe("fresh-session rest posture", () => {
  it("an unseeded session idles with no active turn — the composer is reachable", () => {
    const { session } = unseeded();
    expect(session.snapshot().stage).toBe("idle");
    expect(session.snapshot().turnActive).not.toBe(true);
    session.dispose();
  });

  it("exposes the device identity the draft claim must use", () => {
    const { session } = unseeded();
    expect(session.deviceId).toBe("dev-t");
    session.dispose();
  });
});

describe("sendMessage", () => {
  it("flows through the Session's own stream transport exactly once", async () => {
    const { ports, workbench } = makeRuntime({ draft: DRAFT });
    const openSpy = vi.spyOn(workbench, "openSessionStream");
    const session = createItinerarySession({ sessionId: "s-uni", ports, deviceId: "dev-u" });
    await tick();
    const result = await session.sendMessage("Uji half day", USER);
    expect(result).toMatchObject({ type: "accepted" });
    expect(workbench.sentMessages).toEqual(["Uji half day"]);
    expect(openSpy).toHaveBeenCalledTimes(1);
    session.dispose();
  });

  it("is busy while the send is in flight and settles when it resolves — even with no parts at all", async () => {
    const { ports, workbench } = makeRuntime({ draft: DRAFT });
    let releaseSend: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { releaseSend = resolve; });
    const transport = {
      parts: emptyParts(),
      send: async () => { await gate; },
      close: () => undefined,
    };
    const slow = Object.create(workbench, {
      openSessionStream: { value: () => Promise.resolve(transport) },
    }) as typeof workbench;
    const session = createItinerarySession({ sessionId: "s-flight", ports: { ...ports, workbench: slow }, deviceId: "dev-f" });
    const streaming = session.sendMessage("plan it", USER);
    await tick();
    expect(session.snapshot().turnActive).toBe(true);
    releaseSend?.();
    await streaming;
    /* The production stuck-busy bug died here: the response carried NO parts
     * at all, yet the turn settles at send resolution. */
    expect(session.snapshot().turnActive).toBe(false);
    session.dispose();
  });

});

describe("sendMessage settlement shapes", () => {
  it("a draft-emitting response settles busy and applies the draft", async () => {
    const { ports, workbench } = makeRuntime({ draft: DRAFT });
    const session = createItinerarySession({ sessionId: "s-draft", ports: { ...ports, workbench: streamingGatewayOf(workbench, [DRAFT]) }, deviceId: "dev-d" });
    const result = await session.sendMessage("half day", USER);
    expect(result).toMatchObject({ type: "accepted" });
    await tick();
    expect(session.snapshot().turnActive).toBe(false);
    await vi.waitFor(() => { expect(session.snapshot().stage).toBe("settled"); });
    expect(session.snapshot().clusters.length).toBeGreaterThan(0);
    session.dispose();
  });

  it("a fox_stage-only response (the production text-only reply) still settles busy", async () => {
    const { ports, workbench } = makeRuntime({ draft: DRAFT });
    const foxStageOnly = [{ type: "fox_stage" as const, stage: "planning" as const }];
    const session = createItinerarySession({ sessionId: "s-fox", ports: { ...ports, workbench: streamingGatewayOf(workbench, foxStageOnly) }, deviceId: "dev-x" });
    const result = await session.sendMessage("just text", USER);
    expect(result).toMatchObject({ type: "accepted" });
    await tick();
    /* Differential: before the fix turnActive stayed true forever here. */
    expect(session.snapshot().turnActive).toBe(false);
    session.dispose();
  });

});

describe("sendMessage validation and failure posture", () => {
  it("rejects blank text without touching the transport", async () => {
    const { session, workbench } = unseeded();
    const result = await session.sendMessage("   ", USER);
    expect(result).toMatchObject({ type: "rejected", reason: "message_required" });
    expect(workbench.sentMessages).toEqual([]);
    session.dispose();
  });

  it("surfaces a failed stream open as upstream_unavailable, never unhandled", async () => {
    const { ports } = makeRuntime({ draft: DRAFT });
    const offline = Object.create(ports.workbench, {
      openSessionStream: { value: () => Promise.reject(new Error("offline")) },
    }) as V4RuntimePorts["workbench"];
    const session = createItinerarySession({ sessionId: "s-off", ports: { ...ports, workbench: offline }, deviceId: "dev-o" });
    await tick();
    const result = await session.sendMessage("hello", USER);
    expect(result).toMatchObject({ type: "rejected" });
    expect(session.snapshot().error).toBe("upstream_unavailable");
    expect(session.snapshot().turnActive).toBe(false);
    session.dispose();
  });

  it("rejects after disposal", async () => {
    const { session } = unseeded();
    session.dispose();
    expect(await session.sendMessage("late", USER)).toMatchObject({ type: "rejected", reason: "session_disposed" });
  });
});
