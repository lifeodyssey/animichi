/**
 * `TransitWalkStrip` stories — transit and walk minutes must stay visibly
 * separate (never summed), including the edge case where both are zero.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { storyLocaleOf } from "../../../.storybook/storybook-copy";
import { MicroBlockRenderer } from "./MicroBlockRenderer";
import { microBlockStoryLabels, microCopy } from "./stories-copy";

const meta = {
  title: "Washi/MicroBlocks/TransitWalkStrip",
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const TrainThenWalk: Story = {
  render: (_args, context) => <MicroBlockRenderer labels={microBlockStoryLabels(storyLocaleOf(context.globals))} block={{ kind: "TransitWalkStrip", transitMinutes: 42, walkMinutes: 12 }} />,
  play: async ({ canvasElement, globals }) => {
    const l = storyLocaleOf(globals);
    const canvas = within(canvasElement);
    await expect(canvas.getByText(microCopy("transitUnit", l))).toBeVisible();
    await expect(canvas.getByText(microCopy("walkUnit", l))).toBeVisible();
    await expect(canvas.getByText("42")).toBeVisible();
    await expect(canvas.getByText("12")).toBeVisible();
    await expect(canvas.queryByText("54")).toBeNull();
  },
};

export const WalkOnly: Story = {
  name: "Zero transit · walk only",
  render: (_args, context) => <MicroBlockRenderer labels={microBlockStoryLabels(storyLocaleOf(context.globals))} block={{ kind: "TransitWalkStrip", transitMinutes: 0, walkMinutes: 8 }} />,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("0")).toBeVisible();
    await expect(within(canvasElement).getByText("8")).toBeVisible();
  },
};
