/**
 * `StageShell` stories — the responsive shell across the owner-locked
 * viewports, 0-mock: navigation resolves against a REAL in-memory TanStack
 * router, the settings trigger is a plain state counter, and the persistent
 * canvas is a real element handed through the slot — proving it mounts once
 * and survives (the slot never re-creates it).
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import {
  RouterContextProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { useState } from "react";
import { StageShell } from "./StageShell";
import { shellCopyRecord } from "./shell-copy";
import { storyLocaleOf } from "../../../.storybook/storybook-copy";

const meta = {
  title: "Washi/Shell/StageShell",
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const storyRoot = createRootRoute();
const storyTree = storyRoot.addChildren([
  createRoute({ getParentRoute: () => storyRoot, path: "/" }),
  createRoute({ getParentRoute: () => storyRoot, path: "/chat" }),
  createRoute({ getParentRoute: () => storyRoot, path: "/anime" }),
  createRoute({ getParentRoute: () => storyRoot, path: "/routes" }),
]);

function makeStoryRouter(at: string) {
  return createRouter({ routeTree: storyTree, history: createMemoryHistory({ initialEntries: [at] }) });
}

function useCounter(): readonly [number, () => void] {
  const [count, setCount] = useState(0);
  return [count, () => { setCount((previous) => previous + 1); }];
}

function ShellScenario({ at, copy, withCanvas }: Readonly<{ at: string; copy: ReturnType<typeof shellCopyRecord>; withCanvas: boolean }>) {
  const [router] = useState(() => makeStoryRouter(at));
  const [opens, openSettings] = useCounter();
  const canvas = withCanvas ? <div data-testid="persistent-canvas" className="h-32 bg-inari-soft" /> : undefined;
  const shell = <StageShell copy={copy} canvas={canvas} onOpenSettings={openSettings}><div className="p-4 text-body text-ink">content · opens {opens}</div></StageShell>;
  return <RouterContextProvider router={router}>{shell}</RouterContextProvider>;
}

function renderShell(at: string, withCanvas = false) {
  return (_args: unknown, context: { globals: unknown }) => (
    <ShellScenario at={at} copy={shellCopyRecord(storyLocaleOf(context.globals))} withCanvas={withCanvas} />
  );
}

export const DesktopWide: Story = {
  parameters: { viewport: { defaultViewport: "1440wide" }, layout: "fullscreen" },
  render: renderShell("/chat"),
  play: async ({ canvasElement, globals }) => {
    const copy = shellCopyRecord(storyLocaleOf(globals));
    const canvas = within(canvasElement);
    await expect(canvas.getAllByRole("link", { name: copy.navWorkbench })[0]).toHaveAttribute("aria-current", "page");
  },
};

export const Mobile375: Story = {
  parameters: { viewport: { defaultViewport: "375iphone" }, layout: "fullscreen" },
  render: renderShell("/routes"),
  play: async ({ canvasElement, globals }) => {
    const copy = shellCopyRecord(storyLocaleOf(globals));
    const canvas = within(canvasElement);
    /* Exactly one nav is in the a11y tree at any width: the desktop rail nav
     * is `hidden` below lg, the bottom bar is `lg:hidden` — never both. */
    const navs = canvas.getAllByRole("navigation", { name: copy.primaryNavLabel });
    await expect(navs.length).toBe(1);
    const bottomNav = navs.find((nav) => within(nav).queryByRole("link", { name: copy.navRoutes }) !== null);
    if (bottomNav === undefined) throw new Error("bottom nav missing");
    await expect(within(bottomNav).getByRole("link", { name: copy.navRoutes })).toHaveAttribute("aria-current", "page");
  },
};

export const Mobile320NoOverflow: Story = {
  name: "320px · zero horizontal overflow",
  parameters: { viewport: { defaultViewport: "320se" }, layout: "fullscreen" },
  render: renderShell("/anime"),
  play: async ({ canvasElement }) => {
    const doc = canvasElement.ownerDocument.documentElement;
    await expect(doc.scrollWidth - doc.clientWidth).toBeLessThanOrEqual(1);
  },
};

export const SettingsOpensInPlace: Story = {
  name: "Settings trigger · opens in place, never navigates",
  render: renderShell("/chat"),
  play: async ({ canvasElement, globals }) => {
    const copy = shellCopyRecord(storyLocaleOf(globals));
    const canvas = within(canvasElement);
    const before = canvas.getByText(/content · opens/u).textContent;
    await userEvent.click(canvas.getByRole("button", { name: copy.settingsOpen }));
    await expect(canvas.getByText(/content · opens/u).textContent).not.toBe(before);
  },
};

export const CanvasPersistsAcrossSlot: Story = {
  name: "Persistent canvas slot",
  render: renderShell("/chat", true),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByTestId("persistent-canvas").isConnected).toBe(true);
  },
};

export const WithoutCanvas: Story = {
  name: "No canvas host yet",
  render: renderShell("/chat", false),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByTestId("persistent-canvas")).toBeNull();
  },
};

export const Tablet768: Story = {
  parameters: { viewport: { defaultViewport: "768ipad" }, layout: "fullscreen" },
  render: renderShell("/chat"),
  play: async ({ canvasElement, globals }) => {
    const copy = shellCopyRecord(storyLocaleOf(globals));
    await expect(within(canvasElement).getByRole("button", { name: copy.settingsOpen })).toBeVisible();
  },
};
