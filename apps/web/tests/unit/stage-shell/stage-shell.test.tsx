/**
 * @vitest-environment jsdom
 *
 * SUT: `StageShell` (`src/components/stage-shell/StageShell`) — the Ryugi
 * progressive shell rendered against a REAL in-memory TanStack router.
 *
 * Ways it could fail, written first:
 * 1. a locked destination is missing, mislabelled or points at a wrong href;
 * 2. the active destination is not lit, two are lit, or a parent goes dark
 *    on its child route (`/routes/{id}`, `/anime/{id}`);
 * 3. a settings trigger (rail gear, sidebar account row) navigates instead
 *    of reporting in place, or is not announced as opening a dialog;
 * 4. the retired horizontal top navbar comes back (a nav inside a banner);
 * 5. the stage renders more or fewer than one `<main>`.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StageShell } from "../../../src/components/stage-shell/StageShell";
import { shellCopyRecord } from "../../../src/components/stage-shell/shell-copy";
import { PinnedRouterContext } from "../_router";

const copy = shellCopyRecord("ja");

afterEach(cleanup);

function renderAt(at: string, onOpenSettings = vi.fn()) {
  render(<PinnedRouterContext at={at}><StageShell copy={copy} onOpenSettings={onOpenSettings}><div>content</div></StageShell></PinnedRouterContext>);
  return onOpenSettings;
}

function linksNamed(name: string): HTMLElement[] {
  return screen.getAllByRole("link", { name });
}

describe("StageShell destinations", () => {
  it("renders the three locked destinations in every nav with real hrefs", () => {
    renderAt("/chat");
    for (const [name, href] of [[copy.navChat, "/chat"], [copy.navRoutes, "/routes"], [copy.navWorks, "/anime"]] as const) {
      expect(linksNamed(name).length).toBeGreaterThanOrEqual(3);
      for (const link of linksNamed(name)) expect(link.getAttribute("href")).toBe(href);
    }
  });

  it("lights exactly the current destination in every nav", () => {
    renderAt("/chat");
    expect(linksNamed(copy.navChat).every((link) => link.getAttribute("aria-current") === "page")).toBe(true);
    expect(linksNamed(copy.navRoutes).some((link) => link.hasAttribute("aria-current"))).toBe(false);
    expect(linksNamed(copy.navWorks).some((link) => link.hasAttribute("aria-current"))).toBe(false);
  });

  it.each([
    { at: "/routes/11111111-1111-4111-8111-111111111111", lit: copy.navRoutes, dark: copy.navWorks },
    { at: "/anime/12345", lit: copy.navWorks, dark: copy.navRoutes },
  ])("keeps the parent destination lit on $at", ({ at, lit, dark }) => {
    renderAt(at);
    expect(linksNamed(lit).every((link) => link.getAttribute("aria-current") === "page")).toBe(true);
    expect(linksNamed(dark).some((link) => link.hasAttribute("aria-current"))).toBe(false);
  });

  it("links the あにみち wordmark to the chat stage", () => {
    renderAt("/routes");
    expect(screen.getByRole("link", { name: copy.wordmarkChat }).getAttribute("href")).toBe("/chat");
  });
});

describe("StageShell settings triggers", () => {
  it("the rail gear reports in place, announces a dialog and never navigates", async () => {
    const onOpenSettings = renderAt("/chat");
    const before = window.location.pathname;
    const gear = screen.getByRole("button", { name: copy.settingsOpen });
    await userEvent.click(gear);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(gear.getAttribute("aria-haspopup")).toBe("dialog");
    expect(window.location.pathname).toBe(before);
  });

  it("the bottom-left account row names the guest posture and opens settings", async () => {
    const onOpenSettings = renderAt("/chat");
    const account = screen.getByRole("button", { name: copy.accountGuest });
    await userEvent.click(account);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(account.getAttribute("aria-haspopup")).toBe("dialog");
  });
});

describe("StageShell structure", () => {
  it("owns exactly one main landmark and no navigation inside a top banner", () => {
    const { container } = render(<PinnedRouterContext at="/chat"><StageShell copy={copy} onOpenSettings={vi.fn()}><p>stage</p></StageShell></PinnedRouterContext>);
    expect(container.querySelectorAll("main")).toHaveLength(1);
    expect(within(screen.getByRole("banner")).queryByRole("navigation")).toBeNull();
  });

  it("shows the 進行中のしおり hint when the host passes no routes", () => {
    renderAt("/chat");
    expect(screen.getByRole("region", { name: copy.inProgressLabel }).textContent).toContain(copy.inProgressEmpty);
  });
});
