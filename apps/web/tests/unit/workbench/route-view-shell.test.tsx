/**
 * @vitest-environment jsdom
 *
 * SUT: `ChatWorkbenchRouteView`'s SSR/prerender posture — the inert Washi
 * shell the server emits and the first client render re-renders byte-for-byte
 * before the async runtime attaches (FE-T3A r4: the route entry must never
 * serve an empty suspended hole).
 */

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ChatWorkbenchRouteView } from "../../../src/components/workbench/ChatWorkbenchRouteView";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import type { ItinerarySession } from "../../../src/features/itinerary-session/contract";
import { createMemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { LocaleProvider } from "../../../src/i18n/LocaleProvider";
import { DRAFT, makeRuntime } from "../itinerary-session/fixtures";
import type { V4RuntimePorts } from "../../../src/platform/ports";

afterEach(cleanup);

describe("the SSR shell posture", () => {
  it("renders the inert [data-workbench] shell before the async ports resolve", async () => {
    /* The production entry builds its ports synchronously, but the session
     * assembly still settles a beat after the first paint; the visitor must
     * read the real Washi shell — panes, composer, empty transcript —
     * instead of a blank page, and the composer swaps to interactive once
     * the runtime lands. */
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
    /* `_stage` owns the single LocaleProvider in production; the test mounts
     * the composition root directly, so it wraps one itself. */
    render(
      <LocaleProvider>
        <ChatWorkbenchRouteView search={{}} rawSearch={{}} buildPorts={buildPorts} buildSession={buildSession} magicLink={() => Promise.resolve()} />
      </LocaleProvider>,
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

  it("the inert prelude renders the composer disabled — it cannot discard input — and enabled once attached", async () => {
    /* A visitor typing in the milliseconds before the runtime attaches would
     * meet an enabled textarea whose send is a no-op, silently wiping their
     * message. The prelude therefore renders the composer DISABLED — without
     * the busy hint, since no turn is in flight and "the fox is thinking"
     * would lie — and the live host flips it interactive on attach. */
    let releasePorts: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { releasePorts = resolve; });
    const buildPorts = async (): Promise<V4RuntimePorts> => { await gate; return makeRuntime().ports; };
    render(
      <LocaleProvider>
        <ChatWorkbenchRouteView search={{}} rawSearch={{}} buildPorts={buildPorts} buildSession={(id, ports) => createItinerarySession({ sessionId: id, ports, deviceId: "dev-1" })} magicLink={() => Promise.resolve()} />
      </LocaleProvider>,
    );
    const prelude = screen.getAllByRole("textbox", { name: "Ask the fox" })[0];
    if (prelude === undefined) throw new Error("composer missing");
    expect((prelude as HTMLTextAreaElement).disabled).toBe(true);
    /* No BusyHint: the disabled prelude announces nothing — "the fox is
     * thinking" belongs to a live turn alone. */
    expect(screen.queryByText(/キツネが考え中です|狐狸正在思考|The fox is thinking/u)).toBeNull();
    expect(document.querySelector("[data-workbench]")).not.toBeNull();
    /* The pane tabs are not disabled in the prelude — only the composer is —
     * and their no-op callbacks must survive a click without erroring. */
    for (const tab of screen.getAllByRole("tab")) fireEvent.click(tab);
    if (releasePorts === undefined) throw new Error("ports gate missing");
    releasePorts();
    await act(async () => { await Promise.resolve(); });
    const live = screen.getAllByRole("textbox", { name: "Ask the fox" })[0];
    expect((live as HTMLTextAreaElement).disabled).toBe(false);
  });
});
