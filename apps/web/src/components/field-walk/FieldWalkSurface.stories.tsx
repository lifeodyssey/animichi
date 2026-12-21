/**
 * `Washi/FieldWalk/FieldWalkSurface` — zero-mock stories of the `/walk/$id`
 * field surface across its eight states: the honest connectivity pill, the
 * mountain offline queued hanko, the geo proximity badge, and the hero
 * loading/error/empty fallbacks. Everything renders straight from props —
 * the controller's async flows are proven in the vitest interaction suite, so
 * these canvases document the visual truth, never the plumbing.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { createRef } from "react";
import { FieldWalkSurface } from "./FieldWalkSurface";
import type { FieldWalkSurfaceProps } from "./FieldWalkSurface";
import type { WalkSurfaceState } from "./lib/walk-state";
import { walkCopy, walkLocaleOf } from "./lib/walk-copy";
import { sessionViewOf, UJI_BRIDGE } from "../../features/pilgrimage-stage/stories-fixtures";

const meta = {
  title: "Washi/FieldWalk/FieldWalkSurface",
  component: FieldWalkSurface,
  /* Fullscreen fluid canvas: the field surface is itself a full-viewport
   * mobile page, so a padded story frame would double-count the margin and
   * fake a horizontal overflow the real surface never has. */
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof FieldWalkSurface>;

export default meta;
type Story = StoryObj<typeof meta>;

function baseWalk(): WalkSurfaceState {
  const connectivity = { online: true, pendingOutboxCount: 0, syncing: false };
  const checkIns = { syncedPointIds: new Set<string>(), queuedPointIds: new Set<string>() };
  return { selection: { pointId: "point-uji-bridge" }, connectivity, checkIns, geo: undefined, fieldPhotoUrls: {}, sharing: false, title: walkCopy("routeTitleFallback", "ja") };
}

function walkOf(overrides?: Partial<WalkSurfaceState>): WalkSurfaceState {
  return { ...baseWalk(), ...overrides };
}

function surfaceProps(overrides?: Partial<FieldWalkSurfaceProps>): FieldWalkSurfaceProps {
  return {
    view: sessionViewOf(),
    walk: walkOf(),
    locale: "ja",
    handlers: { onSelectStop: fn(), onCheckIn: fn(), onShare: fn(), onRetry: fn(), onPhotoPicked: fn() },
    photoInputRef: createRef<HTMLInputElement>(),
    ...overrides,
  };
}

function renderSurface(args: FieldWalkSurfaceProps, context: { globals: unknown }) {
  return (
    <div style={{ width: "100%", maxWidth: 430, height: 700, display: "flex" }}>
      <FieldWalkSurface {...args} locale={walkLocaleOf(context.globals)} />
    </div>
  );
}

function surfaceStory(overrides?: Partial<FieldWalkSurfaceProps>): Story {
  return { args: surfaceProps(overrides), render: renderSurface };
}

function fieldPhotoDataUri(): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000"><rect width="800" height="1000" fill="#3d6b57"/><text x="24" y="960" font-size="40" fill="#ffffff" opacity="0.75">現地</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export const Rest: Story = {
  ...surfaceStory(),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("slider")).toBeTruthy();
    await expect(canvasElement.textContent).toContain("0 / 4 巡礼済");
  },
};

export const CheckedInHanko: Story = surfaceStory({
  walk: walkOf({ checkIns: { syncedPointIds: new Set(["point-uji-bridge"]), queuedPointIds: new Set() } }),
});

export const MountainOfflineQueued: Story = {
  ...surfaceStory({
    walk: walkOf({
      connectivity: { online: false, pendingOutboxCount: 2, syncing: false },
      checkIns: { syncedPointIds: new Set(["point-keihan-uji"]), queuedPointIds: new Set(["point-uji-bridge"]) },
    }),
  }),
  play: async ({ canvasElement }) => {
    await expect(canvasElement.textContent).toContain("同期待ち");
    await expect(within(canvasElement).getAllByText("オフライン送信待ち").length).toBeGreaterThanOrEqual(1);
  },
};

export const ProximityArrival: Story = {
  ...surfaceStory({
    walk: walkOf({ geo: { status: "granted", latitude: UJI_BRIDGE.latitude, longitude: UJI_BRIDGE.longitude } }),
  }),
  play: async ({ canvasElement }) => {
    await expect(canvasElement.textContent).toContain("現地付近");
  },
};

export const ProximityFarMeters: Story = surfaceStory({
  walk: walkOf({ geo: { status: "granted", latitude: 34.8844, longitude: 135.7998 } }),
});

export const GeoDenied: Story = surfaceStory({
  walk: walkOf({ geo: { status: "denied" } }),
});

export const Syncing: Story = surfaceStory({
  walk: walkOf({ connectivity: { online: true, pendingOutboxCount: 1, syncing: true } }),
});

export const Sharing: Story = surfaceStory({ walk: walkOf({ sharing: true }) });

export const Loading: Story = surfaceStory({ view: sessionViewOf({ clusters: [] }) });

export const ErrorRetry: Story = {
  ...surfaceStory({ view: sessionViewOf({ clusters: [], error: "upstream_unavailable" }) }),
  play: async ({ canvasElement, args }) => {
    await userEvent.click(within(canvasElement).getByRole("alert").querySelector("button") as HTMLElement);
    await expect(args.handlers.onRetry).toHaveBeenCalledTimes(1);
  },
};

export const Empty: Story = surfaceStory({
  view: sessionViewOf({ clusters: [{ groupId: "group-empty", anchorPoint: { ...UJI_BRIDGE, screenshot_url: "" }, memberPoints: [], swapCandidates: [], duration: { transitMinutes: 0, walkMinutes: 0, dwellMinutes: 0 } }] }),
});

export const DisabledOffline: Story = surfaceStory({
  view: sessionViewOf({ clusters: [], error: "upstream_unavailable" }),
  walk: walkOf({ connectivity: { online: false, pendingOutboxCount: 0, syncing: false } }),
});

export const WithFieldPhoto: Story = surfaceStory({
  walk: walkOf({ fieldPhotoUrls: { "point-uji-bridge": fieldPhotoDataUri() } }),
});

export const StopSwitcherTapTargets: Story = {
  ...surfaceStory(),
  play: async ({ canvasElement }) => {
    const nav = within(canvasElement).getByRole("navigation");
    for (const button of nav.querySelectorAll("button")) {
      await expect(button.className).toContain("walk-stop-tap");
    }
  },
};

export const Focus: Story = {
  args: surfaceProps(),
  render: (args, context) => <div className="ui-force-focus rounded-2xl">{renderSurface(args, context)}</div>,
};
