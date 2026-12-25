/**
 * @vitest-environment jsdom
 *
 * SUT: `MobileNavDrawer` as `StageShell` mounts it — the phone's `=`
 * slide-over.
 *
 * Ways it could fail, written first:
 * 1. the `=` trigger opens nothing, or the sheet lacks the destinations or
 *    the account / settings row;
 * 2. settings from inside the drawer opens on top of a still-open drawer
 *    (two modals stacked), or never opens;
 * 3. a destination tap navigates but leaves the drawer covering the page;
 * 4. Escape strands focus on `<body>` instead of the `=` trigger.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StageShell } from "../../../src/components/stage-shell/StageShell";
import { shellCopyRecord } from "../../../src/components/stage-shell/shell-copy";
import { PinnedRouterContext } from "../_router";

const copy = shellCopyRecord("ja");

afterEach(cleanup);

async function openDrawer(onOpenSettings = vi.fn()) {
  render(<PinnedRouterContext at="/chat"><StageShell copy={copy} onOpenSettings={onOpenSettings}><div>content</div></StageShell></PinnedRouterContext>);
  await userEvent.click(screen.getByRole("button", { name: copy.menuOpen }));
  return { onOpenSettings, drawer: await screen.findByRole("dialog", { name: copy.menuTitle }) };
}

describe("the mobile drawer", () => {
  it("opens with the destinations, the resume section and the account row", async () => {
    const { drawer } = await openDrawer();
    const sheet = within(drawer);
    expect(sheet.getByRole("link", { name: copy.navRoutes }).getAttribute("href")).toBe("/routes");
    expect(sheet.getByRole("region", { name: copy.inProgressLabel })).toBeTruthy();
    expect(sheet.getByRole("button", { name: copy.accountGuest }).getAttribute("aria-haspopup")).toBe("dialog");
  });

  it("closes itself first, then asks the host for settings", async () => {
    const { onOpenSettings, drawer } = await openDrawer();
    await userEvent.click(within(drawer).getByRole("button", { name: copy.accountGuest }));
    await waitFor(() => { expect(screen.queryByRole("dialog", { name: copy.menuTitle })).toBeNull(); });
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("closes when a destination navigates", async () => {
    const { drawer } = await openDrawer();
    await userEvent.click(within(drawer).getByRole("link", { name: copy.navWorks }));
    await waitFor(() => { expect(screen.queryByRole("dialog", { name: copy.menuTitle })).toBeNull(); });
  });

  it("returns focus to the menu trigger on Escape", async () => {
    const { drawer, onOpenSettings } = await openDrawer();
    fireEvent.keyDown(drawer, { key: "Escape" });
    await waitFor(() => { expect(document.activeElement?.getAttribute("aria-label")).toBe(copy.menuOpen); });
    expect(onOpenSettings).not.toHaveBeenCalled();
  });
});
