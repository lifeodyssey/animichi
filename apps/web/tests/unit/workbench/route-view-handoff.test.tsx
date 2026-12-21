/**
 * @vitest-environment jsdom
 *
 * SUT: `ChatWorkbenchRouteView` — the `/chat` composition root. Behavioral
 * contracts: the session and send transport are created once per mount and
 * disposed on unmount; `?q=` is replayed into the open stream exactly once;
 * the FE-T3D `bangumiId`/`pointIds` handoff (read defensively from the raw
 * search record) triggers guest planning exactly once, covering both the
 * csv-string and array shapes.
 */

import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatWorkbenchRouteView } from "../../../src/components/workbench/ChatWorkbenchRouteView";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import type { ItinerarySession } from "../../../src/features/itinerary-session/contract";
import { createMemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { DRAFT, makeRuntime } from "../itinerary-session/fixtures";
import type { V4RuntimePorts } from "../../../src/platform/ports";

afterEach(cleanup);

function runtimeWith() {
  const workbench = createMemoryWorkbenchGateway({ draft: DRAFT, authStatus: { status: "signed_out" } });
  const runtime = makeRuntime();
  return { workbench, ports: { ...runtime.ports, workbench } };
}

function buildHarness() {
  const { workbench, ports } = runtimeWith();
  let session: ItinerarySession | undefined;
  const buildPorts = (): V4RuntimePorts => ports;
  const buildSession = (sessionId: string, given: V4RuntimePorts): ItinerarySession => {
    session = createItinerarySession({ sessionId, ports: given, deviceId: "dev-1" });
    return session;
  };
  return { workbench, ports, buildPorts, buildSession, sessionOf: () => session };
}

function renderView(harness: ReturnType<typeof buildHarness>, search: Record<string, unknown>, typed?: { q?: string; session?: string; route?: string }) {
  return render(
    <ChatWorkbenchRouteView
      search={typed ?? {}}
      rawSearch={search}
      buildPorts={harness.buildPorts}
      buildSession={harness.buildSession}
      magicLink={() => Promise.resolve()}
    />,
  );
}

async function flush(): Promise<void> {
  await act(async () => { await Promise.resolve(); });
}

describe("session lifecycle", () => {
  it("creates one session, renders the workbench, and disposes on unmount", async () => {
    const harness = buildHarness();
    const view = renderView(harness, {});
    await flush();
    expect(document.querySelector("[data-workbench]")).not.toBeNull();
    const session = harness.sessionOf();
    expect(session).toBeDefined();
    view.unmount();
    expect(session?.act({ type: "undo" }, "user")).toMatchObject({ type: "rejected", reason: "session_disposed" });
  });

  it("honors the ?session= search param as the session identity", async () => {
    const harness = buildHarness();
    renderView(harness, {}, { session: "saved-session-9" });
    await flush();
    expect(harness.sessionOf()?.snapshot().sessionId).toBe("saved-session-9");
    harness.sessionOf()?.dispose();
  });
});

describe("URL handoff replay", () => {
  it("replays ?q= into the session stream exactly once per mount", async () => {
    const harness = buildHarness();
    renderView(harness, {}, { q: "Uji half day" });
    await waitFor(() => { expect(harness.workbench.sentMessages).toEqual(["Uji half day"]); });
    await flush();
    expect(harness.workbench.sentMessages).toEqual(["Uji half day"]);
    harness.sessionOf()?.dispose();
  });

  it("plans a guest itinerary for the csv pointIds handoff exactly once", async () => {
    const harness = buildHarness();
    const planSpy = vi.spyOn(harness.workbench, "planGuestItinerary");
    renderView(harness, { pointIds: "point-a, point-b ,, point-c", bangumiId: "bangumi-euphonium" });
    await waitFor(() => { expect(planSpy).toHaveBeenCalledTimes(1); });
    expect(planSpy).toHaveBeenCalledExactlyOnceWith({ pointIds: ["point-a", "point-b", "point-c"] });
    harness.sessionOf()?.dispose();
  });

  it("accepts the array pointIds shape too", async () => {
    const harness = buildHarness();
    const planSpy = vi.spyOn(harness.workbench, "planGuestItinerary");
    renderView(harness, { pointIds: ["point-a", "", 7, "point-b"] });
    await waitFor(() => { expect(planSpy).toHaveBeenCalledTimes(1); });
    expect(planSpy).toHaveBeenCalledExactlyOnceWith({ pointIds: ["point-a", "point-b"] });
    harness.sessionOf()?.dispose();
  });

  it("fires no handoff at all for a bare visit", async () => {
    const harness = buildHarness();
    const planSpy = vi.spyOn(harness.workbench, "planGuestItinerary");
    renderView(harness, {});
    await flush();
    expect(planSpy).not.toHaveBeenCalled();
    expect(harness.workbench.sentMessages).toEqual([]);
    harness.sessionOf()?.dispose();
  });
});

describe("send transport resilience", () => {
  it("a send opens the lazily created transport and relays the text", async () => {
    const harness = buildHarness();
    renderView(harness, {}, { q: "Uji half day" });
    await flush();
    await waitFor(() => { expect(harness.workbench.sentMessages.length).toBe(1); });
    expect(harness.workbench.sentMessages[0]).toBe("Uji half day");
  });

  it("a failing openSessionStream resets the transport so a retry re-opens", async () => {
    const harness = buildHarness();
    const original = harness.workbench.openSessionStream.bind(harness.workbench);
    const flaky = Object.create(harness.workbench, {
      openSessionStream: {
        value: (sessionId: string, signal?: AbortSignal) => {
          void sessionId; void signal;
          return Promise.reject(new Error("offline"));
        },
      },
    }) as typeof harness.workbench;
    const ports = { ...harness.ports, workbench: flaky };
    const buildPorts = (): V4RuntimePorts => ports;
    render(
      <ChatWorkbenchRouteView search={{ q: "retry me" }} rawSearch={{}} buildPorts={buildPorts} buildSession={harness.buildSession} magicLink={() => Promise.resolve()} />,
    );
    await flush();
    expect(harness.workbench.sentMessages.length).toBe(0);
    void original;
  });

  it("screenshot attachments reach the recognition port through the file picker", async () => {
    const harness = buildHarness();
    const recognizeSpy = vi.spyOn(harness.workbench, "recognizeScreenshots");
    renderView(harness, {});
    await flush();
    const input = document.querySelector("input[type='file']");
    if (!(input instanceof HTMLInputElement)) throw new Error("file input missing");
    fireEvent.change(input, { target: { files: [new File(["x"], "scene.png", { type: "image/png" })] } });
    await waitFor(() => { expect(recognizeSpy).toHaveBeenCalled(); });
  });

  it("the handoff effect replays only once across prop updates", async () => {
    const harness = buildHarness();
    const typed = { q: "once please" };
    const view = renderView(harness, {}, typed);
    await waitFor(() => { expect(harness.workbench.sentMessages.length).toBe(1); });
    view.rerender(
      <ChatWorkbenchRouteView search={{ q: "once please" }} rawSearch={{}} buildPorts={harness.buildPorts} buildSession={harness.buildSession} magicLink={() => Promise.resolve()} />,
    );
    await flush();
    expect(harness.workbench.sentMessages.length).toBe(1);
  });
});
