/**
 * @vitest-environment jsdom
 *
 * SUT: `AgentBridgeHost` user flows. Behavioral contracts: a guest's save
 * opens `DeferredAuthDrawer` instead of mutating; a signed-in save
 * dispatches straight into the Session; Escape closes the drawer without
 * saving; the composer path appends the user turn to the transcript and
 * forwards the text to the send port.
 */

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentBridgeHost, type WorkbenchSendPorts } from "../../../src/components/workbench/AgentBridgeHost";
import { workbenchCopyFor } from "../../../src/components/workbench/workbench-copy";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import type { AuthStatusView } from "../../../src/platform/ports";
import { createMemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { DRAFT, SEED, makeRuntime } from "../itinerary-session/fixtures";

afterEach(cleanup);

function firstElement(nodes: HTMLElement[]): HTMLElement {
  const first = nodes[0];
  if (first === undefined) throw new Error("expected at least one element");
  return first;
}


const SEND: WorkbenchSendPorts = {
  sendMessage: () => Promise.resolve(),
  attachScreenshots: () => Promise.resolve(),
};

function runtimeWith(auth: AuthStatusView) {
  const workbench = createMemoryWorkbenchGateway({ draft: DRAFT, authStatus: auth });
  const runtime = makeRuntime();
  return { workbench, ports: { ...runtime.ports, workbench } };
}

function renderHost(auth: AuthStatusView, overrides?: { send?: WorkbenchSendPorts }) {
  const { workbench, ports } = runtimeWith(auth);
  const session = createItinerarySession({ sessionId: "s-1", ports, seed: SEED, deviceId: "dev-1" });
  const host = render(
    <AgentBridgeHost
      copy={workbenchCopyFor("en")}
      session={session}
      ports={ports}
      send={overrides?.send ?? SEND}
      magicLink={() => Promise.resolve()}
    />,
  );
  return { host, session, workbench };
}

async function clickSave() {
  const buttons = screen.getAllByRole("button", { name: "Save the itinerary" });
  await userEvent.click(firstElement(buttons));
}

async function waitAuth(): Promise<void> {
  await act(async () => { await Promise.resolve(); });
}

describe("deferred save flow", () => {
  it("a guest save opens the drawer and persists nothing yet", async () => {
    const { session, workbench } = renderHost({ status: "signed_out" });
    await waitAuth();
    await clickSave();
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(workbench.savedRoutes).toEqual([]);
    session.dispose();
  });

  it("Escape closes the drawer without saving", async () => {
    const { session, workbench } = renderHost({ status: "signed_out" });
    await waitAuth();
    await clickSave();
    expect(await screen.findByRole("dialog")).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => { expect(screen.queryByRole("dialog")).toBeNull(); });
    expect(workbench.savedRoutes).toEqual([]);
    session.dispose();
  });

  it("a signed-in save dispatches directly without the drawer", async () => {
    const { session, workbench } = renderHost({ status: "signed_in", accountId: "u1" });
    await waitAuth();
    await clickSave();
    await vi.waitFor(() => { expect(workbench.savedRoutes.length).toBe(1); });
    expect(screen.queryByRole("dialog")).toBeNull();
    session.dispose();
  });

  it("the guest status shows the saving guidance while the drawer is open", async () => {
    const { session } = renderHost({ status: "signed_out" });
    await waitAuth();
    await clickSave();
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getAllByText("Saving the itinerary…").length).toBeGreaterThan(0);
    session.dispose();
  });
});

describe("composer wiring through the host", () => {
  it("sending appends the user turn and forwards the text to the send port", async () => {
    const sent: string[] = [];
    const send: WorkbenchSendPorts = {
      sendMessage: (text) => { sent.push(text); return Promise.resolve(); },
      attachScreenshots: () => Promise.resolve(),
    };
    const { session } = renderHost({ status: "signed_out" }, { send });
    await waitAuth();
    const input = firstElement(screen.getAllByRole("textbox", { name: "Ask the fox" }));
    await userEvent.type(input, "Uji half day{Enter}");
    expect(sent).toEqual(["Uji half day"]);
    expect(screen.getAllByText("Uji half day").length).toBeGreaterThan(0);
    session.dispose();
  });

  it("attach forwards files to the recognition seam", async () => {
    const attached: number[] = [];
    const send: WorkbenchSendPorts = {
      sendMessage: () => Promise.resolve(),
      attachScreenshots: (files) => { attached.push(files.length); return Promise.resolve(); },
    };
    const { session, host } = renderHost({ status: "signed_out" }, { send });
    await waitAuth();
    const picker = host.container.querySelector("input[type='file']");
    if (!(picker instanceof HTMLInputElement)) throw new Error("file picker missing");
    const file = new File(["x"], "scene.png", { type: "image/png" });
    await userEvent.upload(picker, file);
    expect(attached).toEqual([1]);
    session.dispose();
  });
});
