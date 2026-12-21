/**
 * @vitest-environment jsdom
 *
 * SUT: `AgentBridgeHost` deferred-save flow. Behavioral contracts: a
 * guest's save opens `DeferredAuthDrawer` instead of mutating; a signed-in
 * save dispatches straight into the Session; the drawer's labels are
 * localized from `WorkbenchCopy` (en here); and the claim completion uses
 * the Session's DEVICE id, never the session id — observable in the
 * gateway's `claimedDevices` record.
 */

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { AgentBridgeHost } from "../../../src/components/workbench/AgentBridgeHost";
import { workbenchCopyFor } from "../../../src/components/workbench/workbench-copy";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import { createMemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { DRAFT, SEED, makeRuntime } from "../itinerary-session/fixtures";
import { firstOf, flush, renderHost } from "./host-harness";

afterEach(cleanup);

async function clickSave(): Promise<void> {
  await userEvent.click(firstOf(screen.getAllByRole("button", { name: "Save the itinerary" })));
}

describe("deferred save posture", () => {
  it("a guest save opens the localized drawer and persists nothing yet", async () => {
    const { session, workbench } = renderHost({ authStatus: { status: "signed_out" } });
    await flush();
    await clickSave();
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getByText("Save the itinerary", { selector: "[data-slot='dialog-title'], h2" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send the magic link" })).toBeTruthy();
    expect(workbench.savedRoutes).toEqual([]);
    session.dispose();
  });

  it("a signed-in save dispatches directly — no drawer, the route persists", async () => {
    const { session, workbench } = renderHost();
    await flush();
    await clickSave();
    await waitFor(() => { expect(workbench.savedRoutes.length).toBe(1); });
    expect(screen.queryByRole("dialog")).toBeNull();
    session.dispose();
  });

  it("Escape closes the drawer without persisting anything", async () => {
    const { session, workbench } = renderHost({ authStatus: { status: "signed_out" } });
    await flush();
    await clickSave();
    expect(await screen.findByRole("dialog")).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => { expect(screen.queryByRole("dialog")).toBeNull(); });
    expect(workbench.savedRoutes).toEqual([]);
    session.dispose();
  });
});

describe("device-id claim discipline", () => {
  it("the drawer's claim uses the Session device id, never the session id", async () => {
    const sentEmails: string[] = [];
    const magicLink = (email: string): Promise<void> => { sentEmails.push(email); return Promise.resolve(); };
    const { session, workbench } = renderHost({ authStatus: { status: "signed_in", accountId: "acc-9" }, magicLink });
    await flush();
    expect(session.deviceId).toBe("dev-1");
    expect(session.snapshot().sessionId).toBe("s-1");
    await clickSave();
    await waitFor(() => { expect(workbench.claimedDevices).toContain("dev-1"); });
    expect(workbench.claimedDevices).not.toContain("s-1");
    session.dispose();
  });

  it("auth resolving signed-in while the drawer is open auto-claims the guest draft by device id", async () => {
    let resolveAuth: ((status: { status: "signed_in"; accountId: string }) => void) | undefined;
    const authPromise = new Promise<{ status: "signed_in"; accountId: string }>((resolve) => { resolveAuth = resolve; });
    const base = createMemoryWorkbenchGateway({ draft: DRAFT, authStatus: { status: "signed_in", accountId: "acc-9" } });
    const deferred = Object.create(base, { readAuthStatus: { value: () => authPromise } }) as typeof base;
    const runtime = makeRuntime();
    const ports = { ...runtime.ports, workbench: deferred };
    const session = createItinerarySession({ sessionId: "s-pend", ports, seed: SEED, deviceId: "dev-p" });
    render(<AgentBridgeHost copy={workbenchCopyFor("en")} session={session} ports={ports} magicLink={() => Promise.resolve()} />);
    await flush();
    await clickSave();
    expect(await screen.findByRole("dialog")).toBeTruthy();
    if (resolveAuth === undefined) throw new Error("auth resolver missing");
    const resolve = resolveAuth;
    act(() => { resolve({ status: "signed_in", accountId: "acc-9" }); });
    await waitFor(() => { expect(base.claimedDevices).toContain("dev-p"); });
    expect(base.claimedDevices).not.toContain("s-pend");
    session.dispose();
  });

  it("the magic-link email flow forwards the address through the seam", async () => {
    const sentEmails: string[] = [];
    const magicLink = (email: string): Promise<void> => { sentEmails.push(email); return Promise.resolve(); };
    const { session } = renderHost({ authStatus: { status: "signed_out" }, magicLink });
    await flush();
    await clickSave();
    const input = await screen.findByRole("textbox");
    await userEvent.type(input, "fox@example.com");
    await userEvent.click(screen.getByRole("button", { name: "Send the magic link" }));
    await act(async () => { await Promise.resolve(); });
    expect(sentEmails).toEqual(["fox@example.com"]);
    session.dispose();
  });
});
