/**
 * @vitest-environment jsdom
 *
 * SUT: the shell-chrome contract — `StageShellChrome` (rail posture and the
 * child-route request) as `StageShell` renders it.
 *
 * Ways it could fail, written first:
 * 1. the collapse toggle does not fold the 232px sidebar, or the rail's
 *    expand toggle does not bring it back;
 * 2. `/routes/{id}` misses its rail-by-default, or the `/routes` library
 *    inherits it;
 * 3. a child route's `railCollapsed` request is ignored, or outlives the
 *    route (the sidebar never returns after it unmounts);
 * 4. a stale manual expand fights a later auto-collapse;
 * 5. the request hook throws or mutates something outside a provider.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StageShell } from "../../../src/components/stage-shell/StageShell";
import { railDefaultFor, useStageShellChrome, useStageShellChromeRequest } from "../../../src/components/stage-shell/StageShellChrome";
import { shellCopyRecord } from "../../../src/components/stage-shell/shell-copy";
import { PinnedRouterContext } from "../_router";

const copy = shellCopyRecord("ja");

afterEach(cleanup);

function Requester({ collapsed }: Readonly<{ collapsed: boolean }>) {
  useStageShellChromeRequest({ railCollapsed: collapsed });
  return null;
}

function renderAt(at: string, child: React.ReactNode = <div>content</div>) {
  return render(<PinnedRouterContext at={at}><StageShell copy={copy} onOpenSettings={vi.fn()}>{child}</StageShell></PinnedRouterContext>);
}

function sidebar(): HTMLElement | null {
  return screen.queryByRole("complementary", { name: copy.sidebarLabel });
}

describe("rail posture", () => {
  it("collapses the 232px sidebar to the rail and expands it back", async () => {
    renderAt("/chat");
    await userEvent.click(screen.getByRole("button", { name: copy.collapseSidebar }));
    expect(sidebar()).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: copy.expandSidebar }));
    expect(sidebar()).not.toBeNull();
  });

  it("gives the saved-route timetable the rail by default, never the library", () => {
    expect(railDefaultFor("/routes/11111111-1111-4111-8111-111111111111", {})).toBe(true);
    expect(railDefaultFor("/routes", {})).toBe(false);
    expect(railDefaultFor("/chat", { railCollapsed: true })).toBe(true);
    renderAt("/routes/11111111-1111-4111-8111-111111111111");
    expect(sidebar()).toBeNull();
  });

  it("honours a child route's request and withdraws it on unmount", () => {
    const view = renderAt("/chat", <Requester collapsed />);
    expect(sidebar()).toBeNull();
    view.rerender(<PinnedRouterContext at="/chat"><StageShell copy={copy} onOpenSettings={vi.fn()}><div>gone</div></StageShell></PinnedRouterContext>);
    expect(sidebar()).not.toBeNull();
  });
});

function Flippable() {
  const [collapsed, setCollapsed] = useState(false);
  return <><Requester collapsed={collapsed} /><button type="button" onClick={() => { setCollapsed(true); }}>spots arrive</button></>;
}

describe("manual override", () => {
  it("lets an auto-collapse win over an earlier manual choice", async () => {
    renderAt("/chat", <Flippable />);
    await userEvent.click(screen.getByRole("button", { name: copy.collapseSidebar }));
    await userEvent.click(screen.getByRole("button", { name: copy.expandSidebar }));
    expect(sidebar()).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "spots arrive" }));
    expect(sidebar()).toBeNull();
  });
});

function DetachedProbe() {
  useStageShellChromeRequest({ railCollapsed: true, hideMobileCapsule: true });
  const chrome = useStageShellChrome();
  return <button type="button" onClick={chrome.toggleRail}>{String(chrome.railCollapsed)}-{String(chrome.hideMobileCapsule)}</button>;
}

describe("outside the shell", () => {
  it("answers the detached posture and ignores requests", () => {
    render(<DetachedProbe />);
    const probe = screen.getByRole("button");
    act(() => { probe.click(); });
    expect(probe.textContent).toBe("false-false");
  });
});
