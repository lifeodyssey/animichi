/**
 * `PointHoursNotice` stories — all four opening-hours states with their
 * semantic badge tones (positive / warning / negative / neutral), plus the
 * detail-less minimal posture.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { storyLocaleOf } from "../../../.storybook/storybook-copy";
import type { StoryLocale } from "../../../.storybook/storybook-copy";
import { MicroBlockRenderer } from "./MicroBlockRenderer";
import { microBlockStoryLabels, microCopy } from "./stories-copy";

const meta = {
  title: "Washi/MicroBlocks/PointHoursNotice",
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function renderState(l: StoryLocale, state: string, detail?: string) {
  return <MicroBlockRenderer labels={microBlockStoryLabels(l)} block={{ kind: "PointHoursNotice", pointId: "byodoin", state, detail }} />;
}

export const Open: Story = {
  render: (_args, context) => renderState(storyLocaleOf(context.globals), "open"),
  play: async ({ canvasElement, globals }) => {
    await expect(within(canvasElement).getByText(microCopy("pointOpen", storyLocaleOf(globals)))).toBeVisible();
  },
};

export const ClosingSoon: Story = {
  render: (_args, context) => renderState(storyLocaleOf(context.globals), "closing_soon", microCopy("hoursDetailClosing", storyLocaleOf(context.globals))),
  play: async ({ canvasElement, globals }) => {
    const l = storyLocaleOf(globals);
    await expect(within(canvasElement).getByText(microCopy("pointClosingSoon", l))).toBeVisible();
    await expect(within(canvasElement).getByText(microCopy("hoursDetailClosing", l))).toBeVisible();
  },
};

export const Closed: Story = {
  render: (_args, context) => renderState(storyLocaleOf(context.globals), "closed", microCopy("hoursDetailClosed", storyLocaleOf(context.globals))),
  play: async ({ canvasElement, globals }) => {
    await expect(within(canvasElement).getByText(microCopy("pointClosed", storyLocaleOf(globals)))).toBeVisible();
  },
};

export const HoursUnknown: Story = {
  name: "Hours unknown · neutral, no alarm",
  render: (_args, context) => renderState(storyLocaleOf(context.globals), "hours_unknown"),
  play: async ({ canvasElement, globals }) => {
    await expect(within(canvasElement).getByText(microCopy("pointHoursUnknown", storyLocaleOf(globals)))).toBeVisible();
  },
};
