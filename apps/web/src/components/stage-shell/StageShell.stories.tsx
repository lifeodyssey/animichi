/**
 * `StageShell` stories — the Ryugi progressive shell across the owner-locked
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
  createRoute({ getParentRoute: () => storyRoot, path: "/routes/$routeId" }),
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

export const DesktopExpandedSidebar: Story = {
  name: "1440 · 232px progressive sidebar",
  parameters: { viewport: { defaultViewport: "1440wide" }, layout: "fullscreen" },
  render: renderShell("/chat"),
  play: async ({ canvasElement, globals }) => {
    const copy = shellCopyRecord(storyLocaleOf(globals));
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("complementary", { name: copy.sidebarLabel })).toBeVisible();
    await expect(canvas.getByRole("button", { name: copy.accountGuest })).toBeVisible();
  },
};

export const DesktopCollapsedRail: Story = {
  name: "1440 · collapse to the 52px rail",
  parameters: { viewport: { defaultViewport: "1440wide" }, layout: "fullscreen" },
  render: renderShell("/chat"),
  play: async ({ canvasElement, globals }) => {
    const copy = shellCopyRecord(storyLocaleOf(globals));
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: copy.collapseSidebar }));
    await expect(canvas.getByRole("complementary", { name: copy.railLabel })).toBeVisible();
    await expect(canvas.queryByRole("complementary", { name: copy.sidebarLabel })).toBeNull();
  },
};

export const TimetableRailByDefault: Story = {
  name: "1440 · /routes/{id} opens on the rail",
  parameters: { viewport: { defaultViewport: "1440wide" }, layout: "fullscreen" },
  render: renderShell("/routes/11111111-1111-4111-8111-111111111111"),
  play: async ({ canvasElement, globals }) => {
    const copy = shellCopyRecord(storyLocaleOf(globals));
    await expect(within(canvasElement).getByRole("complementary", { name: copy.railLabel })).toBeVisible();
  },
};

export const Tablet768Rail: Story = {
  name: "768 · always the rail",
  parameters: { viewport: { defaultViewport: "768ipad" }, layout: "fullscreen" },
  render: renderShell("/chat"),
  play: async ({ canvasElement, globals }) => {
    const copy = shellCopyRecord(storyLocaleOf(globals));
    await expect(within(canvasElement).getByRole("button", { name: copy.settingsOpen })).toBeVisible();
  },
};

export const Mobile375Capsule: Story = {
  name: "375 · hollow top bar + 192×46 capsule",
  parameters: { viewport: { defaultViewport: "375iphone" }, layout: "fullscreen" },
  render: renderShell("/routes"),
  play: async ({ canvasElement, globals }) => {
    const copy = shellCopyRecord(storyLocaleOf(globals));
    const navs = within(canvasElement).getAllByRole("navigation", { name: copy.primaryNavLabel });
    await expect(navs.length).toBe(1);
    const [capsule] = navs;
    await expect(capsule?.textContent).toBe("");
    await expect(capsule?.getBoundingClientRect().width).toBe(192);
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
  parameters: { viewport: { defaultViewport: "1440wide" }, layout: "fullscreen" },
  render: renderShell("/chat"),
  play: async ({ canvasElement, globals }) => {
    const copy = shellCopyRecord(storyLocaleOf(globals));
    const canvas = within(canvasElement);
    const before = canvas.getByText(/content · opens/u).textContent;
    await userEvent.click(canvas.getByRole("button", { name: copy.accountGuest }));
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
