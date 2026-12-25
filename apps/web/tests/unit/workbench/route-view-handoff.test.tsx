/**
 * @vitest-environment jsdom
 *
 * SUT: `ChatWorkbenchRouteView` — the `/chat` composition root. Behavioral
 * contracts: before the mount effect the SSR shell renders the inert
 * `[data-workbench]` frame; the Session is created inside the mount effect
 * and disposed on unmount; StrictMode's double-mount exercises create →
 * dispose → create and the SURVIVING Session stays live; the `?q` handoff
 * replays into the Session's own stream exactly once per mount (the stream
 * opens exactly once); the FE-T3D `pointIds` handoff visibly lands the
 * planned stops in the Draft pane; and a bare `/chat` visit renders an
 * immediately enabled composer (B3 deadlock differential).
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatWorkbenchRouteView } from "../../../src/components/workbench/ChatWorkbenchRouteView";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import type { ItinerarySession } from "../../../src/features/itinerary-session/contract";
import { createMemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { LocaleProvider } from "../../../src/i18n/LocaleProvider";
import { DRAFT, makeRuntime } from "../itinerary-session/fixtures";
import type { V4RuntimePorts } from "../../../src/platform/ports";

afterEach(cleanup);

function buildHarness(configureDraft = true) {
  const workbench = createMemoryWorkbenchGateway({ draft: configureDraft ? DRAFT : undefined, authStatus: { status: "signed_out" } });
  const runtime = makeRuntime();
  const ports = { ...runtime.ports, workbench };
  const sessions: ItinerarySession[] = [];
  const buildPorts = (): V4RuntimePorts => ports;
  const buildSession = (sessionId: string, given: V4RuntimePorts): ItinerarySession => {
    const session = createItinerarySession({ sessionId, ports: given, deviceId: "dev-1" });
    sessions.push(session);
    return session;
  };
  return { workbench, ports, buildPorts, buildSession, sessions };
}

type Harness = ReturnType<typeof buildHarness>;

function renderView(harness: Harness, raw: Record<string, unknown>, typed?: { q?: string; session?: string }, strict = false) {
  /* `_stage` owns the single LocaleProvider in production; the test mounts
   * the composition root directly, so it wraps one itself. */
  const element = (
    <LocaleProvider>
      <ChatWorkbenchRouteView
        search={typed ?? {}}
        rawSearch={raw}
        buildPorts={harness.buildPorts}
        buildSession={harness.buildSession}
        magicLink={() => Promise.resolve()}
      />
    </LocaleProvider>
  );
  return render(strict ? <StrictMode>{element}</StrictMode> : element);
}

async function flush(): Promise<void> {
  await act(async () => { await Promise.resolve(); });
}

function liveSession(harness: Harness): ItinerarySession {
  const live = harness.sessions[harness.sessions.length - 1];
  if (live === undefined) throw new Error("no session was ever created");
  return live;
}

describe("lifecycle discipline", () => {
  it("the mount effect opens exactly one stream and renders the workbench", async () => {
    const harness = buildHarness();
    const openSpy = vi.spyOn(harness.workbench, "openSessionStream");
    renderView(harness, {});
    await flush();
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-workbench]")).not.toBeNull();
    liveSession(harness).dispose();
  });

  it("unmount disposes the Session", async () => {
    const harness = buildHarness();
    const view = renderView(harness, {});
    await flush();
    const session = liveSession(harness);
    view.unmount();
    expect(session.act({ type: "undo" }, "user")).toMatchObject({ type: "rejected", reason: "session_disposed" });
  });

  it("StrictMode double-mount leaves a live Session whose act succeeds", async () => {
    const harness = buildHarness();
    renderView(harness, {}, undefined, true);
    await flush();
    const first = harness.sessions[0];
    const live = liveSession(harness);
    expect(harness.sessions.length).toBeGreaterThan(1);
    expect(first).not.toBe(live);
    expect(first?.act({ type: "undo" }, "user")).toMatchObject({ type: "rejected", reason: "session_disposed" });
    expect(live.act({ type: "dismiss_error" }, "user")).toMatchObject({ type: "accepted" });
    expect(document.querySelector("[data-workbench]")).not.toBeNull();
    live.dispose();
  });

  it("honors the ?session= search param as the session identity", async () => {
    const harness = buildHarness();
    renderView(harness, {}, { session: "saved-session-9" });
    await flush();
    expect(liveSession(harness).snapshot().sessionId).toBe("saved-session-9");
    liveSession(harness).dispose();
  });
});

describe("handoff replay", () => {
  it("replays ?q into the Session's own stream", async () => {
    const harness = buildHarness();
    renderView(harness, {}, { q: "Uji half day" });
    await waitFor(() => { expect(harness.workbench.sentMessages).toEqual(["Uji half day"]); });
    liveSession(harness).dispose();
  });

  it("the pointIds handoff visibly lands the planned stops in the Draft pane", async () => {
    const harness = buildHarness(false);
    renderView(harness, { pointIds: "point-a,point-b", bangumiId: "bangumi-euphonium" });
    await waitFor(() => {
      const draft = document.getElementById("workbench-pane-draft");
      expect(draft?.textContent ?? "").toContain("point-a");
    });
    const session = liveSession(harness);
    expect(session.snapshot().clusters.length).toBeGreaterThan(0);
    expect(session.snapshot().turnActive).not.toBe(true);
    session.dispose();
  });

  it("accepts the array pointIds shape too", async () => {
    const harness = buildHarness(false);
    const planSpy = vi.spyOn(harness.workbench, "planGuestItinerary");
    renderView(harness, { pointIds: ["point-a", "", 7, "point-b"] });
    await waitFor(() => { expect(planSpy).toHaveBeenCalledTimes(1); });
    expect(planSpy).toHaveBeenCalledExactlyOnceWith({ pointIds: ["point-a", "point-b"] }, expect.any(String));
    liveSession(harness).dispose();
  });

  it("fires no handoff at all for a bare visit", async () => {
    const harness = buildHarness();
    const planSpy = vi.spyOn(harness.workbench, "planGuestItinerary");
    renderView(harness, {});
    await flush();
    expect(planSpy).not.toHaveBeenCalled();
    expect(harness.workbench.sentMessages).toEqual([]);
    liveSession(harness).dispose();
  });

  it("the handoff replays only once across prop updates", async () => {
    const harness = buildHarness();
    const view = renderView(harness, {}, { q: "once please" });
    await waitFor(() => { expect(harness.workbench.sentMessages.length).toBe(1); });
    view.rerender(
      <LocaleProvider>
        <ChatWorkbenchRouteView search={{ q: "once please" }} rawSearch={{}} buildPorts={harness.buildPorts} buildSession={harness.buildSession} magicLink={() => Promise.resolve()} />
      </LocaleProvider>,
    );
    await flush();
    expect(harness.workbench.sentMessages).toEqual(["once please"]);
    liveSession(harness).dispose();
  });
});

describe("B3 fresh-visit composer posture", () => {
  it("a bare /chat renders an immediately enabled composer — no recognizing deadlock", async () => {
    const harness = buildHarness();
    renderView(harness, {});
    await flush();
    const input = screen.getAllByRole("textbox", { name: "Ask the fox" })[0] as HTMLTextAreaElement;
    expect(input.disabled).toBe(false);
    expect(liveSession(harness).snapshot().stage).toBe("idle");
    liveSession(harness).dispose();
  });

  it("screenshot attachments reach recognition through the file picker", async () => {
    const harness = buildHarness();
    const recognizeSpy = vi.spyOn(harness.workbench, "recognizeScreenshots");
    renderView(harness, {});
    await flush();
    const picker = document.querySelector("input[type='file']");
    if (!(picker instanceof HTMLInputElement)) throw new Error("file input missing");
    fireEvent.change(picker, { target: { files: [new File(["x"], "scene.png", { type: "image/png" })] } });
    await waitFor(() => { expect(recognizeSpy).toHaveBeenCalled(); });
    liveSession(harness).dispose();
  });
});
