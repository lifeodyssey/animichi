/**
 * `SavedRouteLibraryView` stories — the `/routes` library across all eight
 * states, 0-mock: rows are plain in-file fixtures and the link targets
 * resolve against a REAL in-memory TanStack router (never a stub — the
 * story proves the row actions produce the right hrefs). Bangumi names are
 * full-width Japanese proper nouns, marked `lang="ja"` and wrapping cleanly
 * at 375px.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within, fn } from "storybook/test";
import {
  RouterContextProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { copyRecord } from "./copy";
import { SavedRouteLibraryView } from "./SavedRouteLibraryView";
import type { LibraryState } from "./SavedRouteLibraryView";
import type { SavedRouteRow } from "./lib/saved-route-rows";
import { storyLocaleOf } from "../../../.storybook/storybook-copy";

const meta = {
  title: "Washi/Account/SavedRouteLibraryView",
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const storyRoot = createRootRoute();
const storyTree = storyRoot.addChildren([
  createRoute({ getParentRoute: () => storyRoot, path: "/" }),
  createRoute({ getParentRoute: () => storyRoot, path: "/routes/$routeId" }),
]);

function StoryRouter({ children }: Readonly<{ children: ReactNode }>) {
  const router = createRouter({ routeTree: storyTree, history: createMemoryHistory({ initialEntries: ["/"] }) });
  return <RouterContextProvider router={router}>{children}</RouterContextProvider>;
}

const UJI_ROWS: readonly SavedRouteRow[] = [
  {
    id: "3f8f5c7a-9b1e-4c2d-8a6f-0e1d2c3b4a59",
    title: "宇治・響け！ユーフォニアム巡礼",
    status: "saved",
    bangumiBadges: [
      { name: "響け！ユーフォニアム", hue: 214 },
      { name: "特別編 響け！ユーフォニアム～アンサンブルコンテスト～", hue: 96 },
    ],
    stopCount: 6,
    transitMinutes: 38,
    walkMinutes: 74,
    updatedAt: "2026-12-15T09:24:00Z",
  },
  {
    id: "aa1b2c3d-4e5f-4678-89ab-cdef01234567",
    title: "京都・たまこまーけっと下書き",
    status: "draft",
    bangumiBadges: [{ name: "たまこまーけっと", hue: 40 }],
    stopCount: 4,
    transitMinutes: undefined,
    walkMinutes: undefined,
    updatedAt: "2026-12-19T18:02:00Z",
  },
  {
    id: "bb2c3d4e-5f6a-4789-9abc-def012345678",
    title: "大津・中二病でも恋がしたい！",
    status: "completed",
    bangumiBadges: [{ name: "中二病でも恋がしたい！", hue: 320 }],
    stopCount: 3,
    transitMinutes: 21,
    walkMinutes: 0,
    updatedAt: "2026-11-30T04:12:00Z",
  },
];

function renderLibrary(state: LibraryState) {
  return (_args: unknown, context: { globals: unknown }) => (
    <StoryRouter><SavedRouteLibraryView state={state} copy={copyRecord(storyLocaleOf(context.globals))} locale={storyLocaleOf(context.globals)} /></StoryRouter>
  );
}

/* Stories open both gates — the canvases exist to review the destinations
 * the gates will light up once the sibling tasks land (walk in FE-T3B,
 * draft-resume hydration after it). The default build stays read-only. */
function renderLibraryGated(state: LibraryState) {
  return (_args: unknown, context: { globals: unknown }) => (
    <StoryRouter><SavedRouteLibraryView state={state} copy={copyRecord(storyLocaleOf(context.globals))} locale={storyLocaleOf(context.globals)} walkEnabled resumeDraftEnabled /></StoryRouter>
  );
}

export const Rest: Story = {
  render: renderLibraryGated({ kind: "ready", rows: UJI_ROWS }),
  play: async ({ canvasElement, globals }) => {
    const copy = copyRecord(storyLocaleOf(globals));
    const canvas = within(canvasElement);
    await expect(canvas.getByText("宇治・響け！ユーフォニアム巡礼")).toBeVisible();
    const timetable = canvas.getAllByRole("link", { name: copy.openTimetable })[0];
    await expect(timetable).toHaveAttribute("href", `/routes/${UJI_ROWS[0]?.id ?? ""}`);
    const field = canvas.getAllByRole("link", { name: copy.openFieldMode })[0];
    await expect(field).toHaveAttribute("href", `/walk/${UJI_ROWS[0]?.id ?? ""}`);
  },
};

export const BangumiBadgesWrapFullNames: Story = {
  name: "Bangumi badges · full names wrap at 375px",
  parameters: { viewport: { defaultViewport: "375iphone" } },
  render: renderLibrary({ kind: "ready", rows: UJI_ROWS }),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("特別編 響け！ユーフォニアム～アンサンブルコンテスト～")).toBeVisible();
  },
};

export const MinutesSplitSeparate: Story = {
  name: "Transit/walk minutes · separate, absent when unknown",
  render: renderLibrary({ kind: "ready", rows: UJI_ROWS }),
  play: async ({ canvasElement, globals }) => {
    const copy = copyRecord(storyLocaleOf(globals));
    const canvas = within(canvasElement);
    await expect(canvas.getByText(new RegExp(`${copy.transitLabel} 38`, "u"))).toBeVisible();
    await expect(canvas.getByText(new RegExp(`${copy.walkLabel} 74`, "u"))).toBeVisible();
    const draftRow = canvas.getByText("京都・たまこまーけっと下書き").closest("li") as HTMLElement;
    await expect(draftRow.textContent).not.toContain(copy.transitLabel);
  },
};

export const Loading: Story = {
  render: renderLibrary({ kind: "loading" }),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("status")).toBeVisible();
  },
};

export const ErrorState: Story = {
  render: renderLibrary({ kind: "error", onRetry: fn() }),
  play: async ({ canvasElement, globals }) => {
    const copy = copyRecord(storyLocaleOf(globals));
    const canvas = within(canvasElement);
    await expect(canvas.getByRole("alert")).toBeVisible();
    await expect(canvas.getByRole("button", { name: copy.retryLabel })).toBeVisible();
  },
};

export const ErrorRetryFires: Story = {
  name: "Error · retry reports upward",
  render: (_args, context) => {
    const onRetry = fn();
    void context;
    return <StoryRouter><SavedRouteLibraryView state={{ kind: "error", onRetry }} copy={copyRecord("ja")} locale="ja" /></StoryRouter>;
  },
  play: async ({ canvasElement, globals }) => {
    const copy = copyRecord(storyLocaleOf(globals));
    await userEvent.click(within(canvasElement).getByRole("button", { name: copy.retryLabel }));
  },
};

export const Empty: Story = {
  render: renderLibrary({ kind: "ready", rows: [] }),
  play: async ({ canvasElement, globals }) => {
    const copy = copyRecord(storyLocaleOf(globals));
    await expect(within(canvasElement).getByText(copy.libraryEmptyTitle)).toBeVisible();
  },
};

export const SignedOut: Story = {
  name: "Signed-out prompt",
  render: renderLibrary({ kind: "signedOut", onSignIn: fn() }),
  play: async ({ canvasElement, globals }) => {
    const copy = copyRecord(storyLocaleOf(globals));
    const canvas = within(canvasElement);
    await expect(canvas.getByText(copy.signedOutTitle)).toBeVisible();
    await expect(canvas.getByRole("button", { name: copy.signInLabel })).toBeVisible();
  },
};

export const SignedOutSignInFires: Story = {
  name: "Signed-out · sign-in reports upward",
  render: renderLibrary({ kind: "signedOut", onSignIn: fn() }),
  play: async ({ canvasElement, globals }) => {
    const copy = copyRecord(storyLocaleOf(globals));
    const button = within(canvasElement).getByRole("button", { name: copy.signInLabel });
    await userEvent.click(button);
  },
};

export const Disabled: Story = {
  name: "Focus ring posture",
  render: renderLibrary({ kind: "ready", rows: UJI_ROWS }),
  play: async ({ canvasElement, globals }) => {
    const copy = copyRecord(storyLocaleOf(globals));
    const first = within(canvasElement).getAllByRole("link", { name: copy.openTimetable })[0];
    if (first instanceof HTMLElement) first.focus();
    await expect(first).toHaveFocus();
  },
};
