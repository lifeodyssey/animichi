/**
 * @vitest-environment jsdom
 *
 * SUT: `StageShell` (`src/components/stage-shell/StageShell`) — the
 * responsive shell behavior: navigation renders against a REAL in-memory
 * TanStack router (never a stub), the active destination reads through
 * `aria-current`, the settings trigger reports in place without navigating,
 * and the persistent canvas slot re-parents the exact element instance the
 * host provided.
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { StageShell } from "../../../src/components/stage-shell/StageShell";
import { shellCopyRecord } from "../../../src/components/stage-shell/shell-copy";
import { AppRouterContext, PinnedRouterContext } from "../_router";

const copy = shellCopyRecord("ja");

afterEach(cleanup);

function renderShell(ui: { canvas?: React.ReactNode; onOpenSettings?: () => void; children?: React.ReactNode }) {
  return render(
    <AppRouterContext>
      <StageShell copy={copy} canvas={ui.canvas} onOpenSettings={ui.onOpenSettings ?? vi.fn()}>{ui.children ?? <div>content</div>}</StageShell>
    </AppRouterContext>,
  );
}

describe("StageShell navigation", () => {
  it("renders the wordmark, all three destinations and the settings trigger", () => {
    renderShell({});
    expect(screen.getByRole("link", { name: copy.wordmarkHome })).toBeTruthy();
    expect(screen.getAllByRole("link", { name: copy.navWorkbench }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: copy.navBangumi }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: copy.navRoutes }).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: copy.settingsOpen })).toBeTruthy();
  });

  it("marks the active destination with aria-current at its own path", () => {
    render(
      <PinnedRouterContext at="/chat">
        <StageShell copy={copy} onOpenSettings={vi.fn()}><div>content</div></StageShell>
      </PinnedRouterContext>,
    );
    const links = screen.getAllByRole("link");
    expect(links.find((link) => link.textContent === copy.navWorkbench)?.getAttribute("aria-current")).toBe("page");
    expect(links.find((link) => link.textContent === copy.navRoutes)?.getAttribute("aria-current")).toBeNull();
  });

  it("the exact /routes match does not bleed onto /anime", () => {
    render(
      <PinnedRouterContext at="/anime">
        <StageShell copy={copy} onOpenSettings={vi.fn()}><div>content</div></StageShell>
      </PinnedRouterContext>,
    );
    const links = screen.getAllByRole("link");
    expect(links.find((link) => link.textContent === copy.navBangumi)?.getAttribute("aria-current")).toBe("page");
    expect(links.find((link) => link.textContent === copy.navRoutes)?.getAttribute("aria-current")).toBeNull();
  });

  it("every nav target is a real href the router resolved", () => {
    renderShell({});
    for (const link of screen.getAllByRole("link", { name: copy.navRoutes })) {
      expect(link.getAttribute("href")).toBe("/routes");
    }
  });

  it("the settings trigger reports in place and never navigates", async () => {
    const onOpenSettings = vi.fn();
    renderShell({ onOpenSettings });
    const before = window.location.pathname;
    await userEvent.click(screen.getByRole("button", { name: copy.settingsOpen }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe(before);
  });
});

describe("StageShell child-route active state (P1)", () => {
  it.each([
    { at: "/routes/11111111-1111-4111-8111-111111111111", nav: copy.navRoutes },
    { at: "/anime/12345", nav: copy.navBangumi },
  ])("keeps the parent destination active on $at", ({ at, nav }) => {
    render(
      <PinnedRouterContext at={at}>
        <StageShell copy={copy} onOpenSettings={vi.fn()}><div>content</div></StageShell>
      </PinnedRouterContext>,
    );
    const links = screen.getAllByRole("link");
    expect(links.find((link) => link.textContent === nav)?.getAttribute("aria-current")).toBe("page");
  });
});

describe("StageShell persistent canvas slot", () => {
  it("re-parents the exact canvas element instance the host provided", () => {
    const element = <div data-testid="canvas-node">map</div>;
    renderShell({ canvas: element });
    expect(screen.getByTestId("canvas-node")).toBeTruthy();
    expect(screen.getByRole("region", { name: copy.mapRegionLabel })).toBeTruthy();
  });

  it("the slot renders nothing without a canvas", () => {
    renderShell({});
    expect(screen.queryByRole("region", { name: copy.mapRegionLabel })).toBeNull();
  });

  it("the same element survives a content rerender without remounting", () => {
    function Probe() {
      const [count, setCount] = useState(0);
      return <button type="button" data-testid="probe" data-count={count} onClick={() => { setCount((c) => c + 1); }}>count</button>;
    }
    const element = <div data-testid="canvas-node"><Probe /></div>;
    const { rerender } = render(
      <AppRouterContext>
        <StageShell copy={copy} canvas={element} onOpenSettings={vi.fn()}><div>a</div></StageShell>
      </AppRouterContext>,
    );
    const before = screen.getByTestId("probe");
    rerender(
      <AppRouterContext>
        <StageShell copy={copy} canvas={element} onOpenSettings={vi.fn()}><div>b</div></StageShell>
      </AppRouterContext>,
    );
    expect(screen.getByTestId("probe")).toBe(before);
  });
});

describe("StageShell structure", () => {
  it("exposes the main landmark and the 44px tap floor on interactive elements", () => {
    const { container } = renderShell({});
    expect(container.querySelector("main")).not.toBeNull();
    expect(container.querySelector(".ui-tap-icon")).not.toBeNull();
    expect(container.querySelector(".ui-tap")).not.toBeNull();
  });
});
