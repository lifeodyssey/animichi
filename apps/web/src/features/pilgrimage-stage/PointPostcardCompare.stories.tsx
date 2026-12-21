/**
 * `PointPostcardCompare` stories — zero-mock: both frames are inline
 * data-URI SVGs, so no network ever runs. The slider is exercised as real
 * behavior: keyboard stepping moves `aria-valuenow`, the hanko stamp and
 * the offline outbox badge render in the vermilion印章 style.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { PointPostcardCompare, type PointPostcardCompareProps } from "./PointPostcardCompare";
import { compareLabels, stageLocaleOf } from "./stories-copy";
import { UJI_BRIDGE, flatPhotoDataUri } from "./stories-fixtures";

const meta = {
  title: "Washi/Stage/PointPostcardCompare",
  component: PointPostcardCompare,
} satisfies Meta<typeof PointPostcardCompare>;

export default meta;
type Story = StoryObj<typeof meta>;

const ANIME_FRAME = flatPhotoDataUri("#c8553d", "アニメ");
const FIELD_PHOTO = flatPhotoDataUri("#3d6b57", "現地");

function localizedProps(args: PointPostcardCompareProps, globals: unknown): PointPostcardCompareProps {
  return { ...args, labels: compareLabels(stageLocaleOf(globals)) };
}

function renderCompare(args: PointPostcardCompareProps, context: { globals: unknown }) {
  return <PointPostcardCompare {...localizedProps(args, context.globals)} />;
}

function baseArgs(): PointPostcardCompareProps {
  return {
    point: UJI_BRIDGE,
    animeFrameUrl: ANIME_FRAME,
    fieldPhotoUrl: FIELD_PHOTO,
    onCheckIn: fn(),
    onShare: fn(),
    labels: compareLabels("ja"),
  };
}

export const Rest: Story = {
  args: baseArgs(),
  render: renderCompare,
  play: async ({ canvasElement, globals }) => {
    const labels = compareLabels(stageLocaleOf(globals));
    const slider = within(canvasElement).getByRole("slider", { name: labels.sliderLabel });
    await expect(slider).toHaveAttribute("aria-valuenow", "50");
  },
};

export const SliderKeyboard: Story = {
  args: baseArgs(),
  render: renderCompare,
  play: async ({ canvasElement, globals }) => {
    const slider = within(canvasElement).getByRole("slider", { name: compareLabels(stageLocaleOf(globals)).sliderLabel });
    slider.focus();
    for (const [keys, expected] of [["{ArrowRight}", "55"], ["{Shift>}{ArrowRight}{/Shift}", "70"], ["{Home}", "0"], ["{End}", "100"]] as const) {
      await userEvent.keyboard(keys);
      await expect(slider).toHaveAttribute("aria-valuenow", expected);
    }
  },
};

export const SliderHandleHitSize: Story = {
  args: baseArgs(),
  render: renderCompare,
  play: async ({ canvasElement, globals }) => {
    const labels = compareLabels(stageLocaleOf(globals));
    const slider = within(canvasElement).getByRole("slider", { name: labels.sliderLabel });
    const handle = slider.querySelector("span[aria-hidden='true']:last-child");
    const style = handle instanceof HTMLElement ? handle.style : ({ minHeight: "", minWidth: "" } as CSSStyleDeclaration);
    await expect(style.minHeight).toBe("44px");
    await expect(style.minWidth).toBe("44px");
  },
};

export const CheckInEmitsCallback: Story = {
  args: baseArgs(),
  render: renderCompare,
  play: async ({ canvasElement, args, globals }) => {
    const labels = compareLabels(stageLocaleOf(globals));
    await userEvent.click(within(canvasElement).getByRole("button", { name: labels.checkInLabel }));
    await expect(args.onCheckIn).toHaveBeenCalledWith(UJI_BRIDGE.id);
  },
};

export const CheckedInHanko: Story = {
  args: { ...baseArgs(), checkedIn: true },
  render: renderCompare,
  play: async ({ canvasElement, globals }) => {
    const labels = compareLabels(stageLocaleOf(globals));
    await expect(within(canvasElement).getByRole("img", { name: labels.checkedInLabel })).toBeVisible();
    await expect(within(canvasElement).queryByRole("button", { name: labels.checkInLabel })).toBeNull();
  },
};

export const OfflineQueued: Story = {
  args: { ...baseArgs(), checkedIn: true, offlineQueued: true },
  render: renderCompare,
  play: async ({ canvasElement, globals }) => {
    const labels = compareLabels(stageLocaleOf(globals));
    await expect(within(canvasElement).getByText(labels.offlineQueuedLabel)).toBeVisible();
  },
};

export const ShareEmitsCallback: Story = {
  args: baseArgs(),
  render: renderCompare,
  play: async ({ canvasElement, args, globals }) => {
    const labels = compareLabels(stageLocaleOf(globals));
    await userEvent.click(within(canvasElement).getByRole("button", { name: labels.shareLabel }));
    await expect(args.onShare).toHaveBeenCalledWith(UJI_BRIDGE.id);
  },
};

export const Sharing: Story = {
  args: { ...baseArgs(), sharing: true },
  render: renderCompare,
  play: async ({ canvasElement, globals }) => {
    const labels = compareLabels(stageLocaleOf(globals));
    await expect(within(canvasElement).getByRole("button", { name: labels.sharingLabel })).toBeVisible();
  },
};

export const MissingFieldPhoto: Story = {
  args: { ...baseArgs(), fieldPhotoUrl: undefined },
  render: renderCompare,
  play: async ({ canvasElement, globals }) => {
    const labels = compareLabels(stageLocaleOf(globals));
    await expect(within(canvasElement).getByText(labels.fieldPlaceholder)).toBeVisible();
  },
};

export const Disabled: Story = {
  args: { ...baseArgs(), disabled: true },
  render: renderCompare,
  play: async ({ canvasElement, globals }) => {
    const labels = compareLabels(stageLocaleOf(globals));
    await expect(within(canvasElement).getByRole("button", { name: labels.checkInLabel })).toBeDisabled();
    await expect(within(canvasElement).getByRole("button", { name: labels.shareLabel })).toBeDisabled();
  },
};

export const Loading: Story = {
  args: { ...baseArgs(), loading: true },
  render: renderCompare,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByRole("status")).toBeVisible();
  },
};

export const ErrorState: Story = {
  args: { ...baseArgs(), error: "upstream_unavailable", onRetry: fn() },
  render: renderCompare,
  play: async ({ canvasElement, args }) => {
    const alert = within(canvasElement).getByRole("alert");
    await userEvent.click(within(alert).getByRole("button"));
    await expect(args.onRetry).toHaveBeenCalledTimes(1);
  },
};

export const Empty: Story = {
  args: { ...baseArgs(), animeFrameUrl: "", fieldPhotoUrl: undefined },
  render: renderCompare,
  play: async ({ canvasElement, globals }) => {
    const labels = compareLabels(stageLocaleOf(globals));
    await expect(within(canvasElement).getByText(labels.emptyTitle)).toBeVisible();
  },
};

export const Focus: Story = {
  args: baseArgs(),
  render: (args, context) => <div className="ui-force-focus rounded-2xl">{renderCompare(args, context)}</div>,
};
