/**
 * `Washi/FieldWalk/FieldWalkSurface` — zero-mock stories of the `/walk/$id`
 * field surface across its states: the honest connectivity pill, the
 * mountain offline queued hanko, the geo proximity badge, and the hero
 * loading/error/empty fallbacks. Everything renders straight from props —
 * the controller's async flows are proven in the vitest interaction suite, so
 * these canvases document the visual truth, never the plumbing.
 *
 * Locale discipline (B7): every play function reads its expectations through
 * `walkCopy` / `stageLocaleOf(globals)` — never a hardcoded Japanese string —
 * so the same plays pass under the ja, zh AND en toolbar locales.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { createRef } from "react";
import { FieldWalkSurface } from "./FieldWalkSurface";
import type { FieldWalkSurfaceProps } from "./FieldWalkSurface";
import type { WalkSurfaceState } from "./lib/walk-state";
import { walkCopy, walkLocaleOf, walkProgressText } from "./lib/walk-copy";
import { stageCopy, stageLocaleOf } from "../../features/pilgrimage-stage/stories-copy";
import type { StageLocale } from "../../features/pilgrimage-stage/stories-copy";
import { sessionViewOf, UJI_BRIDGE, flatPhotoDataUri } from "../../features/pilgrimage-stage/stories-fixtures";

const meta = {
  title: "Washi/FieldWalk/FieldWalkSurface",
  component: FieldWalkSurface,
  /* Fullscreen fluid canvas: the field surface is itself a full-viewport
   * mobile page (min-h-100dvh), so a padded story frame would double-count
   * the margin and fake a horizontal overflow the real surface never has. */
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof FieldWalkSurface>;

export default meta;
type Story = StoryObj<typeof meta>;

function localeOfGlobals(globals: unknown): StageLocale {
  return stageLocaleOf(globals);
}

function baseWalk(): WalkSurfaceState {
  const connectivity = { online: true, pendingOutboxCount: 0, syncing: false };
  const checkIns = { syncedPointIds: new Set<string>(), queuedPointIds: new Set<string>() };
  return { selection: { pointId: "point-uji-bridge" }, connectivity, checkIns, geo: undefined, fieldPhotoUrls: {}, sharing: false, title: walkCopy("routeTitleFallback", "ja"), hydrating: false };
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
  return <FieldWalkSurface {...args} locale={walkLocaleOf(context.globals)} />;
}

function surfaceStory(overrides?: Partial<FieldWalkSurfaceProps>): Story {
  return { args: surfaceProps(overrides), render: renderSurface };
}

/* The active walk hero carries BOTH frames — the anime scene and the field
 * photograph — so the compare slider divides two real pictures and the
 * empty placeholder never renders sliced across the divider (V2). */
function activeWalkMedia(): Pick<WalkSurfaceState, "fieldPhotoUrls"> {
  return { fieldPhotoUrls: { [UJI_BRIDGE.id]: flatPhotoDataUri("#3d6b57", "現地") } };
}

export const Rest: Story = {
  ...surfaceStory({ walk: walkOf({ ...activeWalkMedia(), geo: { status: "granted", latitude: 34.8844, longitude: 135.7998 } }) }),
  play: async ({ canvasElement, globals }) => {
    const locale = localeOfGlobals(globals);
    await expect(within(canvasElement).getByRole("slider")).toBeTruthy();
    await expect(canvasElement.textContent).toContain(walkProgressText(0, 4, locale));
    await expect(canvasElement.textContent).toContain(walkCopy("onlineLabel", locale));
  },
};

export const CheckedInHanko: Story = surfaceStory({
  walk: walkOf({ ...activeWalkMedia(), checkIns: { syncedPointIds: new Set(["point-uji-bridge"]), queuedPointIds: new Set() } }),
});

export const MountainOfflineQueued: Story = {
  ...surfaceStory({
    walk: walkOf({
      ...activeWalkMedia(),
      connectivity: { online: false, pendingOutboxCount: 2, syncing: false },
      checkIns: { syncedPointIds: new Set(["point-keihan-uji"]), queuedPointIds: new Set(["point-uji-bridge"]) },
    }),
  }),
  play: async ({ canvasElement, globals }) => {
    const locale = localeOfGlobals(globals);
    await expect(canvasElement.textContent).toContain(walkCopy("offlineQueuedPrefix", locale));
    await expect(within(canvasElement).getAllByText(stageCopy("offlineQueuedLabel", locale)).length).toBeGreaterThanOrEqual(1);
  },
};

export const ProximityArrival: Story = {
  ...surfaceStory({
    walk: walkOf({ ...activeWalkMedia(), geo: { status: "granted", latitude: UJI_BRIDGE.latitude, longitude: UJI_BRIDGE.longitude } }),
  }),
  play: async ({ canvasElement, globals }) => {
    await expect(canvasElement.textContent).toContain(walkCopy("arrivalNearbyLabel", localeOfGlobals(globals)));
  },
};

export const ProximityFarMeters: Story = surfaceStory({
  walk: walkOf({ ...activeWalkMedia(), geo: { status: "granted", latitude: 34.8844, longitude: 135.7998 } }),
});

export const GeoDenied: Story = surfaceStory({
  walk: walkOf({ ...activeWalkMedia(), geo: { status: "denied" } }),
});

export const Syncing: Story = surfaceStory({
  walk: walkOf({ connectivity: { online: true, pendingOutboxCount: 1, syncing: true } }),
});

export const Sharing: Story = surfaceStory({ walk: walkOf({ sharing: true }) });

export const Loading: Story = surfaceStory({
  view: sessionViewOf({ clusters: [] }),
  walk: walkOf({ hydrating: true }),
});

export const ErrorRetry: Story = {
  ...surfaceStory({ view: sessionViewOf({ clusters: [], error: "upstream_unavailable" }) }),
  play: async ({ canvasElement, args }) => {
    await userEvent.click(within(canvasElement).getByRole("alert").querySelector("button") as HTMLElement);
    await expect(args.handlers.onRetry).toHaveBeenCalledTimes(1);
  },
};

export const Empty: Story = surfaceStory({
  view: sessionViewOf({ clusters: [] }),
});

export const DisabledOffline: Story = surfaceStory({
  view: sessionViewOf({ clusters: [], error: "upstream_unavailable" }),
  walk: walkOf({ connectivity: { online: false, pendingOutboxCount: 0, syncing: false } }),
});

export const WithFieldPhoto: Story = surfaceStory({
  walk: walkOf(activeWalkMedia()),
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
