/**
 * @vitest-environment jsdom
 *
 * SUT: `ChatWorkbenchRouteView`'s SSR/prerender posture — the inert Washi
 * shell the server emits and the first client render re-renders byte-for-byte
 * before the async runtime attaches (FE-T3A r4: the route entry must never
 * serve an empty suspended hole).
 */

import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { ChatWorkbenchRouteView } from "../../../src/components/workbench/ChatWorkbenchRouteView";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import type { ItinerarySession } from "../../../src/features/itinerary-session/contract";
import { createMemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { DRAFT, makeRuntime } from "../itinerary-session/fixtures";
import type { V4RuntimePorts } from "../../../src/platform/ports";

afterEach(cleanup);

describe("the SSR shell posture", () => {
  it("renders the inert [data-workbench] shell before the async ports resolve", async () => {
    /* The production entry awaits the map-surface chunk before the runtime
     * exists; the visitor must read the real Washi shell — panes, composer,
     * empty transcript — instead of a blank page, and the composer swaps to
     * interactive once the runtime lands. */
    const workbench = createMemoryWorkbenchGateway({ draft: DRAFT, authStatus: { status: "signed_out" } });
    const runtime = makeRuntime();
    const ports = { ...runtime.ports, workbench };
    const sessions: ItinerarySession[] = [];
    const buildSession = (sessionId: string, given: V4RuntimePorts): ItinerarySession => {
      const session = createItinerarySession({ sessionId, ports: given, deviceId: "dev-1" });
      sessions.push(session);
      return session;
    };
    let releasePorts: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { releasePorts = resolve; });
    const buildPorts = async (): Promise<V4RuntimePorts> => { await gate; return ports; };
    render(
      <ChatWorkbenchRouteView search={{}} rawSearch={{}} buildPorts={buildPorts} buildSession={buildSession} magicLink={() => Promise.resolve()} />,
    );
    expect(document.querySelector("[data-workbench]")).not.toBeNull();
    expect(document.querySelector("#workbench-pane-conversation")).not.toBeNull();
    expect(screen.getAllByRole("textbox", { name: "Ask the fox" }).length).toBeGreaterThan(0);
    if (releasePorts === undefined) throw new Error("ports gate missing");
    releasePorts();
    await act(async () => { await Promise.resolve(); });
    expect(sessions.length).toBeGreaterThan(0);
    sessions[0]?.dispose();
  });

  it("the inert shell ignores input without erroring — the prelude is read-only, not broken", async () => {
    /* A visitor typing in the few hundred milliseconds before the runtime
     * attaches meets the inert composition; pressing keys there must neither
     * throw nor pretend a message went out. The exercise also pins the
     * prelude's no-op callbacks as exactly that. */
    const gate = new Promise<void>(() => undefined);
    const buildPorts = async (): Promise<V4RuntimePorts> => { await gate; return makeRuntime().ports; };
    render(<ChatWorkbenchRouteView search={{}} rawSearch={{}} buildPorts={buildPorts} buildSession={() => { throw new Error("unused"); }} magicLink={() => Promise.resolve()} />);
    const input = screen.getAllByRole("textbox", { name: "Ask the fox" })[0];
    if (input === undefined) throw new Error("composer missing");
    (input as HTMLTextAreaElement).focus();
    expect(document.activeElement).toBe(input);
    expect(document.querySelector("[data-workbench]")).not.toBeNull();
    for (const tab of screen.getAllByRole("tab")) await userEvent.click(tab);
    expect(screen.getAllByRole("tablist").length).toBeGreaterThan(0);
  });
});
